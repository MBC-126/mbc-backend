// Optional fixtures for the dedicated staging application. The secrets come from its environment.
const stagingId = 'app_cab76311-7860-480f-b5dd-d825f638108a';
const sites = ['recette-a', 'recette-b'];

async function provisionAccounts(strapi, env) {
  if (!env.MBC_PREPROD_ACCOUNTS) return;
  if (env.MBC_PREPROD !== 'true' || env.APP_ID !== stagingId) throw new Error('Application de recette requise.');
  let accounts;
  try { accounts = JSON.parse(env.MBC_PREPROD_ACCOUNTS); }
  catch { throw new Error('Format des comptes de recette invalide.'); }
  if (!Array.isArray(accounts) || !accounts.length || accounts.length > 20)
    throw new Error('Prévoir entre un et vingt comptes de recette.');
  const names = new Set();
  for (const account of accounts) {
    if (!account || typeof account.username !== 'string' || !/^test-[a-z0-9-]{1,30}$/.test(account.username) ||
        names.has(account.username) || typeof account.password !== 'string' || account.password.length < 20 ||
        Buffer.byteLength(account.password) > 72 || !Array.isArray(account.sites) ||
        account.sites.some(code => !sites.includes(code))) throw new Error('Compte de recette invalide.');
    names.add(account.username);
  }

  await strapi.db.transaction(async ({trx}) => {
    await trx.raw('SELECT pg_advisory_xact_lock(126, 442)');
    const role = await strapi.db.query('plugin::users-permissions.role').findOne({where:{type:'authenticated'}});
    if (!role) throw new Error('Rôle membre de recette absent.');
    const service = strapi.plugin('users-permissions').service('user');
    // Staging only: the historical management screen needs these routes. Each one is guarded by the place-manager policy,
    // except the listings and the requester's cancellation. Never reservation update/delete nor place create/delete here.
    const granted = ['api::infrastructure.infrastructure.' + ['find','findOne','update','addBlackout','getBlackouts','deleteBlackout','regenICSToken','calendarICS'].join(',api::infrastructure.infrastructure.'),
      'api::reservation.reservation.' + ['find','findOne','approve','reject','cancel'].join(',api::reservation.reservation.')].join(',').split(',');
    for (const action of granted) {
      if (!await strapi.db.query('plugin::users-permissions.permission').findOne({where:{action,role:role.id}}))
        await strapi.db.query('plugin::users-permissions.permission').create({data:{action,role:role.id}});
    }
    for (const site of sites) {
      await trx.raw(`INSERT INTO mbc_sites.site AS existing(code,name) VALUES (?,?)
        ON CONFLICT (code) DO UPDATE SET name = excluded.name WHERE existing.name = ?`,
        [site, site === 'recette-a' ? 'Base aérienne 126 · Ventiseri-Solenzara' : 'Base aérienne 113 · Saint-Dizier',
          site === 'recette-a' ? 'Base de recette A' : 'Base de recette B']);
      await require('./examples.cjs').seedExamples(trx, site);
    }
    // A few bases not yet open, to show agents the bases to come (greyed in « Choisir ma base »). Never reopened here.
    for (const [code, name] of [['ba105','Base aérienne 105 · Évreux-Fauville'],['ba118','Base aérienne 118 · Mont-de-Marsan'],
      ['ba123','Base aérienne 123 · Orléans-Bricy'],['ba701','Base aérienne 701 · Salon-de-Provence'],['ba702','Base aérienne 702 · Avord']])
      await trx.raw('INSERT INTO mbc_sites.site(code,name,active) VALUES (?,?,false) ON CONFLICT (code) DO NOTHING', [code, name]);
    for (const {username, password, sites: memberships} of accounts) {
      const email = username + '@example.invalid';
      const existing = await strapi.db.query('plugin::users-permissions.user').findMany({
        where:{$or:[{username},{email}]}
      });
      if (existing.length) {
        if (existing.length !== 1 || existing[0].username !== username || existing[0].email !== email ||
            existing[0].provider !== 'local') throw new Error('Conflit avec un compte existant.');
        const account = existing[0];
        if (!await service.validatePassword(password, account.password || '')) {
          await service.edit(account.id, {password});
        }
        continue;
      }
      const user = await service.add({
        username,email,password,provider:'local',confirmed:true,blocked:false,role:role.id,
        firstName:'Agent',lastName:username,unit:'Recette'
      });
      if (!user.documentId) throw new Error('Identité de recette indisponible.');
      for (const site of new Set(memberships)) {
        const subject = 'strapi:' + user.documentId;
        await trx.raw("INSERT INTO mbc_sites.access_request(site,subject,email,status) VALUES (?,?,?,'accepted')",[site,subject,email]);
        await trx.raw("INSERT INTO mbc_sites.membership(site,subject,role) VALUES (?,?,'member')",[site,subject]);
        await trx.raw("INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES (?,'recette','initial-membership',?::jsonb)",
          [site,JSON.stringify({subject})]);
      }
    }
    // Staging only, applied once: test-membre answers as a referent of base A so that messaging can be tried end to end.
    const marker = await trx.raw("SELECT 1 FROM mbc_sites.audit WHERE site='recette-a' AND action='fixture-referents' LIMIT 1");
    if (!marker.rows.length) {
      const holder = await trx.raw(`SELECT 'strapi:'||u.document_id AS subject FROM up_users u
        JOIN mbc_sites.membership m ON m.site='recette-a' AND m.subject='strapi:'||u.document_id WHERE u.username='test-membre' LIMIT 1`);
      if (holder.rows.length) {
        for (const label of ['Référent Mixité', 'Président des Sous-Officiers'])
          await trx.raw(`INSERT INTO mbc_sites.referent(id,site,subject,function_label,display_name)
            VALUES (gen_random_uuid(),'recette-a',?,?,'Camille Membre (recette)') ON CONFLICT DO NOTHING`, [holder.rows[0].subject, label]);
        await trx.raw("INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ('recette-a','recette','fixture-referents','{}'::jsonb)");
      }
    }
    // Staging only, applied once: test-mobile keeps a single home base (B) and visits base A, to try the temporary assignment.
    const single = await trx.raw("SELECT 1 FROM mbc_sites.audit WHERE site='recette-a' AND action='fixture-single-home' LIMIT 1");
    if (!single.rows.length) {
      await trx.raw(`DELETE FROM mbc_sites.membership WHERE site='recette-a' AND subject IN
        (SELECT 'strapi:'||document_id FROM up_users WHERE username='test-mobile')`);
      await trx.raw("INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ('recette-a','recette','fixture-single-home','{}'::jsonb)");
    }
    // Staging only, applied once: test-membre manages base A in the visual editor (recette sign-in), to try mails and proposals.
    const chief = await trx.raw("SELECT 1 FROM mbc_sites.audit WHERE site='recette-a' AND action='fixture-base-manager' LIMIT 1");
    if (!chief.rows.length) {
      await trx.raw(`UPDATE mbc_sites.membership SET role='manager' WHERE site='recette-a' AND subject IN
        (SELECT 'strapi:'||document_id FROM up_users WHERE username='test-membre')`);
      await trx.raw("INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ('recette-a','recette','fixture-base-manager','{}'::jsonb)");
    }
    // Staging only, applied once: test-membre manages the bookable places of base A, to try the historical management screen.
    const managed = await trx.raw("SELECT 1 FROM mbc_sites.audit WHERE site='recette-a' AND action='fixture-place-manager' LIMIT 1");
    if (!managed.rows.length) {
      const inserted = await trx.raw(`INSERT INTO infrastructures_managers_lnk(infrastructure_id,user_id)
        SELECT p.id,u.id FROM infrastructures p JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
        CROSS JOIN up_users u WHERE c.site='recette-a' AND NOT coalesce(p.is_free_access,false) AND u.username='test-membre'
          AND NOT EXISTS (SELECT 1 FROM infrastructures_managers_lnk l WHERE l.infrastructure_id=p.id AND l.user_id=u.id) RETURNING 1`);
      if (inserted.rows.length) await trx.raw("INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ('recette-a','recette','fixture-place-manager','{}'::jsonb)");
    }
  });
  strapi.log.info(`Comptes de recette vérifiés : ${accounts.length}.`);
}
module.exports = {provisionAccounts};
