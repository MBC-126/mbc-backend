const {
  randomUUID,createHash
} = require('node:crypto');
const {
  field,
  fail,
  ingest,
  role,
  readers,
  editors,
  strong,
  decide,
  audit,
  standing,
  account,
  emails
} = require('./store.cjs');
const auth = require('./auth.cjs');
const {announce} = require('./roles.cjs');
const publications = require('./publications.cjs');
const equipment = require('./equipment.cjs');
const community = require('./community.cjs');
const moderation = require('./moderation.cjs');
const bookings = require('./bookings.cjs');
const messages = require('./messages.cjs');
const assistant = require('./assistant.cjs');
const content = require('./content.cjs');
const menusLib = require('./menus.cjs');
const {records} = require('./records.cjs');
const {readService, serviceList, contentCandidates, proposeContent, decideContent, pendingRequests} = require('./services.cjs');
const { directory, isCentral, referents, changeReferent } = require('./directory.cjs');
const portal = require('node:fs');
const path = require('node:path');
const assets = {
  '/': 'index.html',
  '/portal.js': 'portal.js',
  '/portal.css': 'portal.css',
  '/icons.js': 'icons.js',
  '/logo.png': 'logo.png'
};
// The visual CMS is a static build served next to the portal, so both can be compared.
const cmsTypes = {html: 'html', js: 'js', css: 'css', png: 'png', jpg: 'jpg', svg: 'svg', woff2: 'woff2', json: 'json'};
function cmsAsset(route) {
  const relative = route === '/cms' || route === '/cms/' ? 'index.html' : route.slice('/cms/'.length);
  if (!/^[A-Za-z0-9._/-]+$/.test(relative) || relative.split('/').some(part => part === '..' || part === '')) return null;
  const type = cmsTypes[path.extname(relative).slice(1)];
  const file = path.join(__dirname, 'web', 'cms', relative);
  return type && file.startsWith(path.join(__dirname, 'web', 'cms') + path.sep) && portal.existsSync(file) ? {type, file} : null;
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// What an agent may do on a base depends on being assigned there, on a declared temporary assignment, or neither.
const away = 'Déclarez votre déplacement sur cette base pour utiliser ce service.';
async function present(db, site, user) {
  const status = await standing(db, site, user.subject);
  if (status === 'none') fail(403, away);
  return status;
}
async function assigned(db, site, user, message) {
  if (await standing(db, site, user.subject) !== 'member') fail(403, message);
}
const unitsOnly = 'Le matériel des unités est réservé aux personnels affectés à cette base.';

// Declare, extend or end a temporary assignment (90 days at most) on a base other than the home base.
async function planVisit(db, site, user, body) {
  const {rows: [base]} = await db.query(`SELECT code,(now() AT TIME ZONE timezone)::date::text AS today FROM mbc_sites.site
    WHERE code=$1 AND active FOR SHARE`, [site]);
  if (!base) fail(404, 'Base indisponible.');
  if (body.end === true) {
    await db.query('DELETE FROM mbc_sites.visit WHERE site=$1 AND subject=$2', [site, user.subject]);
    return {visit: null};
  }
  if (await standing(db, site, user.subject) === 'member') fail(409, 'C’est votre base d’affectation.');
  const until = typeof body.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.until) && new Date(body.until).toISOString().slice(0, 10) === body.until ? body.until : null;
  if (!until) fail(400, 'Indiquez la date de fin du déplacement.');
  const last = new Date(Date.parse(base.today) + 90 * 86400000).toISOString().slice(0, 10);
  if (until < base.today || until > last) fail(400, 'Le déplacement doit se terminer dans les 90 prochains jours.');
  await db.query(`INSERT INTO mbc_sites.visit(subject,site,until) VALUES ($1,$2,$3)
    ON CONFLICT (subject,site) DO UPDATE SET until=excluded.until`, [user.subject, site, until]);
  await audit(db, site, user.subject, 'declare-visit', {until});
  return {visit: {site, until}};
}

async function dispatch(ctx, db, cfg) {
  const route = ctx.path.slice('/multisite'.length);
  const post = ctx.method === 'POST',
    get = ctx.method === 'GET';
  const body = ctx.request.body || {};
  // The classic portal is retired: its address now opens the visual editor.
  if (get && route === '/') { ctx.redirect('/multisite/cms/'); return; }
  if (get && Object.hasOwn(assets, route)) {
    ctx.type = path.extname(assets[route]).slice(1);
    ctx.body = portal.readFileSync(path.join(__dirname, 'web', assets[route]));
    return;
  }
  if (get && (route === '/cms' || route.startsWith('/cms/'))) {
    const asset = cmsAsset(route);
    if (!asset) fail(404, 'Page introuvable.');
    ctx.type = asset.type;
    ctx.body = portal.readFileSync(asset.file);
    return;
  }
  if (route === '/auth/recette' && (get || post)) return auth.recette(ctx, db, cfg, body);
  if (cfg.oidcDisabled && route.startsWith('/auth/')) fail(503, 'Connexion forte indisponible.');
  if (get && route === '/auth/start') return auth.start(ctx, db, cfg);
  if (get && route === '/auth/callback') return auth.finish(ctx, db, cfg);
  if (post && route === '/auth/exchange' && !cfg.portalOnly) return auth.exchange(db, body);
  if (post && route === '/mail/menus') return ingest(db, ctx.get('authorization'), body);
  if (post && route === '/mail/publications') return publications.receive(db,ctx.get('authorization'),body);
  if (post && route === '/assist/reply') return assistant.reply(db, {assistant: 'assistant' in cfg ? cfg.assistant : assistant.config(process.env), pushEnabled: !!cfg.pushEnabled}, ctx.get('authorization'), body);
  if (post && route === '/assist/sender') return assistant.sender(db, {assistant: 'assistant' in cfg ? cfg.assistant : assistant.config(process.env)}, ctx.get('authorization'), body);
  if (post && route === '/assist/proposals') return assistant.deposit(db, {assistant: 'assistant' in cfg ? cfg.assistant : assistant.config(process.env)}, ctx.get('authorization'), body);
  const user = await auth.current(ctx, db, cfg);
  user.central = isCentral(cfg, user);
  // Work to do once the transaction is saved (mails); the middleware runs it after COMMIT.
  user.after = [];
  if (ctx.state) ctx.state.mbcAfter = user.after;
  if (post && route === '/logout') {
    if (user.subject.startsWith('strapi:')) {
      await db.query('UPDATE mbc_sites.session SET revoked=true WHERE token_hash=$1', [user.token_hash]);
      await db.query('DELETE FROM mbc_sites.device WHERE session_hash=$1', [user.token_hash]);
    } else await db.query('DELETE FROM mbc_sites.session WHERE token_hash=$1', [user.token_hash]);
    if (user.kind === 'portal') ctx.cookies.set(auth.sessionCookie, null, auth.cookie);
    return {
      ok: true
    };
  }
  if (user.kind==='mobile' && ['/inbox','/inbox/read','/inbox/delete'].includes(route)) {
    const visible=`i.subject=$1 AND i.created_at<=now() AND EXISTS (SELECT 1 FROM mbc_sites.site s WHERE s.code=i.site AND s.active AND
      (i.kind<>'notice' OR (s.notices_enabled AND EXISTS(SELECT 1 FROM mbc_sites.membership m WHERE m.site=i.site AND m.subject=i.subject))))`;
    if(get && route==='/inbox'){
      const before=ctx.query?.before ? auth.rowId(ctx.query.before) : null;
      const {rows}=await db.query(`SELECT i.id,i.site,s.name,i.kind,i.state,i.title,i.detail,i.created_at,i.read_at
        FROM mbc_sites.inbox i JOIN mbc_sites.site s ON s.code=i.site WHERE ${visible} AND ($2::int IS NULL OR i.id<$2)
        ORDER BY i.id DESC LIMIT 31`,[user.subject,before]);
      return {items:rows.slice(0,30),next:rows.length>30?rows[29].id:null};
    }
    if(post && route==='/inbox/read' && body.all===true) {
      await db.query(`UPDATE mbc_sites.inbox i SET read_at=now() WHERE ${visible} AND read_at IS NULL`,[user.subject]);
      return {ok:true};
    }
    if(post && route==='/inbox/delete') {
      await db.query(`DELETE FROM mbc_sites.inbox i WHERE i.subject=$1 AND id=$2`,[user.subject,auth.rowId(body.id)]);
      return {ok:true};
    }
    if(post && route==='/inbox/read') {
      const {rowCount}=await db.query(`UPDATE mbc_sites.inbox i SET read_at=coalesce(read_at,now()) WHERE ${visible} AND id=$2`,
        [user.subject,auth.rowId(body.id)]);
      if(!rowCount && !(await db.query(`SELECT 1 FROM mbc_sites.inbox i WHERE ${visible} AND id=$2`,[user.subject,auth.rowId(body.id)])).rows.length)fail(404,'Notification indisponible.');
      return {ok:true};
    }
  }
  if (post && route === '/device/remove') {
    if (user.kind!=='mobile') fail(403,'Session mobile requise.');
    await db.query('DELETE FROM mbc_sites.device WHERE token=$1 AND session_hash=$2',[field(body.token,4096),user.token_hash]);
    return {ok:true};
  }
  // Grade and unit are free text, kept in the app account; first and last names come from ProConnect.
  if (post && route === '/profile' && user.kind === 'mobile') {
    if (!user.subject.startsWith('strapi:')) fail(403, 'Compte indisponible.');
    const text = (value, label) => {
      if (typeof value !== 'string' || value.trim().length > 80) fail(400, label + ' invalide (80 caractères au plus).');
      return value.trim();
    };
    const grade = text(body.grade, 'Grade'), unit = text(body.unit, 'Unité');
    const {rowCount} = await db.query('UPDATE public.up_users SET rank=$1,unit=$2,updated_at=now() WHERE document_id=$3', [grade, unit, user.subject.slice(7)]);
    if (!rowCount) fail(404, 'Compte introuvable.');
    return {ok: true};
  }
  if (post && route === '/onboarding' && user.kind === 'mobile') {
    await db.query('INSERT INTO mbc_sites.onboarding(subject) VALUES ($1) ON CONFLICT (subject) DO UPDATE SET done_at=now()', [user.subject]);
    return {ok: true};
  }
  if (post && route === '/device') {
    if (user.kind !== 'mobile' || !cfg.pushEnabled) fail(403, 'Notifications indisponibles.');
    const token = field(body.token, 4096);
    if (body.previousToken && body.previousToken!==token) {
      await db.query('DELETE FROM mbc_sites.device WHERE token=$1 AND session_hash IN (SELECT token_hash FROM mbc_sites.session WHERE subject=$2)',
        [field(body.previousToken,4096),user.subject]);
    }
    await db.query('INSERT INTO mbc_sites.device(token,session_hash) VALUES ($1,$2) ON CONFLICT(token) DO UPDATE SET session_hash=excluded.session_hash', [token, user.token_hash]);
    return {
      ok: true
    };
  }
  if (route === '/directory') return directory(db,cfg,user,ctx.method,body);
  if (get && route === '/me') {
    // The central administration sees every base, in preparation too, as their manager.
    const {
      rows: sites
    } = user.central ? await db.query(`SELECT s.code,s.name,'manager' AS role,s.active FROM mbc_sites.site s ORDER BY s.name,s.code`)
      : await db.query(`SELECT s.code,s.name,m.role FROM mbc_sites.site s JOIN mbc_sites.membership m
      ON m.site=s.code WHERE m.subject=$1 AND s.active ORDER BY s.name`, [user.subject]);
    const {
      rows: requests
    } = await db.query('SELECT site,status FROM mbc_sites.access_request WHERE subject=$1 ORDER BY site', [user.subject]);
    return {
      sites,
      openSites: (await db.query('SELECT code,name FROM mbc_sites.site WHERE active ORDER BY name,code')).rows,
      closedSites: (await db.query('SELECT code,name FROM mbc_sites.site WHERE NOT active ORDER BY name,code')).rows,
      ...(user.kind === 'mobile' ? {
        services: serviceList,
        notificationAccount: createHash('sha256').update(cfg.origin+'|'+user.subject).digest('hex'),
        // Identity shown on the profile screen: only what the agent entered in the historical account.
        account: user.subject.startsWith('strapi:') ? (await db.query(`SELECT id::text AS id,first_name AS "firstName",last_name AS "lastName",rank AS grade,unit,
          coalesce(is_app_admin,false) AS "isAppAdmin"
          FROM public.up_users WHERE document_id=$1`,[user.subject.slice(7)])).rows[0] ?? null : null,
        // The welcome tour is shown once per account. An account moved from version 1.4 keeps its base with no join date.
        onboarding: {
          done: (await db.query('SELECT 1 FROM mbc_sites.onboarding WHERE subject=$1', [user.subject])).rows.length > 0,
          migrated: (await db.query(`SELECT s.code,s.name FROM mbc_sites.membership m JOIN mbc_sites.site s ON s.code=m.site
            WHERE m.subject=$1 AND m.joined_at IS NULL AND s.active ORDER BY s.name LIMIT 1`, [user.subject])).rows[0] ?? null
        },
        capabilities: ['bookings','equipmentRequests','moderation','catalogSearch','communityPosts','inbox','referentDirectory','referentMessages',...(!cfg.oidcDisabled && (isCentral(cfg,user) || sites.some(site => site.role !== 'member')) ? ['managementPortal'] : [])]
      } : {}),
      requests,
      ...(user.kind === 'mobile' ? {visits: (await db.query(`SELECT v.site,v.until::text AS until FROM mbc_sites.visit v
        JOIN mbc_sites.site s ON s.code=v.site AND s.active WHERE v.subject=$1 AND v.until>=(now() AT TIME ZONE s.timezone)::date
        ORDER BY v.site`, [user.subject])).rows} : {}),
      // Opaque per-person key: the editor keeps unpublished changes in the browser under it.
      ...(user.kind==='portal' ? {account: createHash('sha256').update(cfg.origin+'|portal|'+user.subject).digest('hex').slice(0,32)} : {}),
      ...(user.kind==='portal' ? {managementRequests:(await db.query('SELECT site,status,requested_role FROM mbc_sites.management_request WHERE subject=$1 ORDER BY site',[user.subject])).rows} : {}),
      central: isCentral(cfg,user),
      pushEnabled: !!cfg.pushEnabled
    };
  }
  if (user.kind === 'mobile' && route === '/messages' && get) return messages.list(db, user);
  const thread = /^\/messages\/([^/]+)$/.exec(route);
  if (user.kind === 'mobile' && thread) {
    if (get) return messages.read(db, user, thread[1], ctx.query?.before);
    if (post) return messages.change(db, user, thread[1], body, !!cfg.pushEnabled);
  }
  const match = /^\/sites\/([a-z0-9-]{1,48})\/([a-z-]+)(?:\/([^/]+))?$/.exec(route);
  if (!match) fail(404, 'Page introuvable.');
  const [, site, action, id] = match;
  if (action === 'content-candidates' && id) {
    strong(user);
    if (!isCentral(cfg,user)) fail(403,'Administration centrale requise.');
    if (get) return contentCandidates(db,site,id,ctx.query || {});
    if (post) return proposeContent(db,site,id,user,body);
    fail(404,'Page introuvable.');
  }
  if (get && action === 'records' && id && user.kind === 'mobile') {
    if (id === 'equipment') await assigned(db, site, user, unitsOnly);
    return records(db, site, id, {visitor: await standing(db, site, user.subject) !== 'member'});
  }
  if (get && action === 'services' && id && user.kind === 'mobile') return readService(db, site, id, ctx.query?.before, ctx.query?.search);
  if (user.kind === 'mobile') {
    if (post && action === 'visit-plan' && !id) return planVisit(db,site,user,body);
    if (get && action === 'referents' && !id) return referents(db,site,user.subject);
    if (post && action === 'contact' && id) { await present(db,site,user); return messages.contact(db,site,user,id,body,!!cfg.pushEnabled); }
    if (get && action === 'discussion' && id) return messages.discussion(db,site,user,id,ctx.query?.document);
    if (post && action === 'discussion' && id) { await present(db,site,user); return messages.discuss(db,site,user,id,body,!!cfg.pushEnabled); }
    if (action === 'community' && id) {
      if (post) {
        // Small ads are sales between people of the base: only those assigned there publish them.
        if (id === 'marketplace') await assigned(db,site,user,'Les petites annonces sont publiées par les personnels affectés à cette base.');
        else await present(db,site,user);
        return community.submit(db,site,user,id,body);
      }
      if (get) return community.list(db,site,user,id,false,ctx.query?.before);
    }
    if (post && action === 'my-posts' && uuid.test(id)) return community.decide(db,site,user,id,body,false);
    if (post && action === 'reports' && id) { await present(db,site,user); return moderation.report(db,site,user,id,body); }
    if (post && action === 'request-equipment' && id) { await assigned(db,site,user,unitsOnly); return equipment.create(db,site,user,id,body); }
    if (get && action === 'equipment-availability' && id) { await assigned(db,site,user,unitsOnly); return equipment.availability(db,site,id,ctx.query || {}); }
    if (get && action === 'my-equipment' && !id) return equipment.list(db,site,user,false,ctx.query?.before);
    if (post && action === 'equipment-requests' && id) return equipment.change(db,site,user,id,body,false);
    if (get && action === 'my-bookings' && !id) return bookings.mine(db,site,user);
    if (get && action === 'booking-slots' && id) return bookings.available(db,site,user,id,ctx.query || {},await present(db,site,user) === 'visitor');
    if (post && action === 'book' && id) return bookings.reserve(db,site,user,id,body,await present(db,site,user) === 'visitor');
    if (post && action === 'bookings' && id && body.action === 'cancel') return bookings.change(db,site,user,id,body);
  }
  if (post && user.kind==='portal' && (action==='management-access' || action==='access') && !id) {
    strong(user);
    const {rows:[base]}=await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE',[site]);
    if(!base)fail(404,'Base indisponible.');
    const requestedRole=body.role ?? 'manager';
    if (!['editor','manager'].includes(requestedRole)) fail(400,'Habilitation inconnue.');
    const {rows:[current]}=await db.query('SELECT role FROM mbc_sites.membership WHERE site=$1 AND subject=$2',[site,user.subject]);
    if (current?.role==='manager' || current?.role===requestedRole) return {ok:true};
    const {rowCount}=await db.query(`INSERT INTO mbc_sites.management_request(site,subject,email,requested_role) VALUES ($1,$2,$3,$4)
      ON CONFLICT(site,subject) DO UPDATE SET status='pending',email=excluded.email,requested_role=excluded.requested_role
      WHERE mbc_sites.management_request.status<>'pending'`,[site,user.subject,user.email,requestedRole]);
    if(rowCount)await audit(db,site,user.subject,'request-management',{});
    return {ok:true};
  }
  if (post && action === 'access' && !id) {
    // Joining one's home base: immediate for the trusted military addresses, a request to the manager otherwise.
    const trusted = cfg.trustedDomains ?? String(process.env.MBC_SITES_TRUSTED_DOMAINS || 'intradef.gouv.fr').split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
    const {rows: [open]} = await db.query('SELECT code FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE', [site]);
    if (!open) fail(404, 'Code de base inconnu.');
    if ((await db.query('SELECT 1 FROM mbc_sites.membership WHERE site=$1 AND subject=$2', [site, user.subject])).rows.length) return {ok: true, joined: true};
    const domain = String(user.email || '').toLowerCase().split('@')[1] || '';
    // Someone who manages or edits another base keeps that role until the central administration moves it.
    const {rows: roles} = await db.query(`SELECT s.name,m.role FROM mbc_sites.membership m JOIN mbc_sites.site s ON s.code=m.site
      WHERE m.subject=$1 AND m.site<>$2 AND m.role<>'member' ORDER BY s.name`, [user.subject, site]);
    if (trusted.includes(domain) && !roles.length) {
      // One home base: joining a new one leaves the previous one.
      const {rows: left} = await db.query("DELETE FROM mbc_sites.membership WHERE subject=$1 AND site<>$2 AND role='member' RETURNING site", [user.subject, site]);
      await db.query("INSERT INTO mbc_sites.membership(site,subject,role) VALUES ($1,$2,'member')", [site, user.subject]);
      await db.query(`INSERT INTO mbc_sites.access_request(site,subject,email,status) VALUES ($1,$2,$3,'accepted')
        ON CONFLICT(site,subject) DO UPDATE SET status='accepted',email=excluded.email`, [site, user.subject, user.email || '']);
      await db.query('DELETE FROM mbc_sites.visit WHERE site=$1 AND subject=$2', [site, user.subject]);
      for (const l of left) await audit(db, l.site, user.subject, 'leave', {to: site});
      await audit(db, site, user.subject, 'join', {});
      return {ok: true, joined: true};
    }
    const {
      rows
    } = await db.query(`INSERT INTO mbc_sites.access_request(site,subject,email)
      SELECT code,$2,$3 FROM mbc_sites.site WHERE code=$1 AND active
      ON CONFLICT (site,subject) DO UPDATE SET status='pending',email=excluded.email
      WHERE mbc_sites.access_request.status='refused' RETURNING site`, [site, user.subject, user.email]);
    if (!rows.length && !(await db.query('SELECT 1 FROM mbc_sites.access_request WHERE site=$1 AND subject=$2', [site, user.subject])).rows.length) fail(404, 'Code de base inconnu.');
    if (rows.length) await audit(db, site, user.subject, 'request-access', {});
    // Someone who runs another base is told why their sign-up waits: they keep that role.
    return {
      ok: true,
      pending: true,
      ...(roles.length ? {keeps: {base: roles[0].name, role: roles[0].role}} : {})
    };
  }
  if (get && !id && (action === 'feed' || (action === 'visit' && user.kind === 'mobile'))) {
    const visiting = action === 'visit';
    const scope = visiting
      ? (await db.query('SELECT menus_enabled,notices_enabled,timezone FROM mbc_sites.site WHERE code=$1 AND active FOR SHARE', [site])).rows[0]
      : await role(db, site, user, readers);
    if (!scope) fail(404, 'Cette base est indisponible.');
    const {
      rows: menus
    } = await db.query(`SELECT menu_date::text AS date,meal,courses FROM mbc_sites.menu WHERE site=$1
      AND $2 AND menu_date BETWEEN (now() AT TIME ZONE $3)::date-1 AND (now() AT TIME ZONE $3)::date+31 ORDER BY menu_date`, [site, scope.menus_enabled, scope.timezone]);
    const {
      rows: notices
    } = await db.query("SELECT title,body FROM mbc_sites.notice WHERE site=$1 AND $2 AND status='published' AND show_notice AND (expires_at IS NULL OR expires_at>now()) ORDER BY updated_at DESC LIMIT 30", [site, scope.notices_enabled]);
    return {
      menus: menus.map(m => ({...m, courses: menusLib.parse(m.courses)})),
      notices,
      menusEnabled: scope.menus_enabled,
      sessionExpiresAt: new Date(user.expires).getTime()
    };
  }
  strong(user);
  if (action === 'message-reports') return messages.reports(db,cfg,user,site,ctx.method,id,body);
  const scope = await role(db, site, user, editors);
  if (action === 'referents' && !id) {
    if (scope.role !== 'manager') fail(403,'Responsable de base requis.');
    if (get) return referents(db,site,null,true);
    if (post) return changeReferent(db,site,user,body);
  }
  if (action === 'visitor-posts' && scope.role==='manager') {
    if(get && id) return community.list(db,site,user,id,true,ctx.query?.before);
    if(post && uuid.test(id)) return community.decide(db,site,user,id,body,true);
  }
  if (action === 'moderation' && scope.role === 'manager') {
    if (get && !id) return {items:await moderation.queue(db,site)};
    if (post && id) return moderation.resolve(db,site,user,id,body);
  }
  if (action === 'editor-requests' && scope.role === 'manager') {
    if(get && !id) return (await db.query("SELECT subject,email FROM mbc_sites.management_request WHERE site=$1 AND status='pending' AND requested_role='editor' ORDER BY email",[site])).rows;
    if(post && !id && ['accept','refuse'].includes(body.action)) {
      const subject=field(body.subject,1024);
      if(subject===user.subject || !await account(db,subject)) fail(403,'Habilitation refusée.');
      const {rowCount}=await db.query(`UPDATE mbc_sites.management_request SET status=$3
        WHERE site=$1 AND subject=$2 AND status='pending' AND requested_role='editor'`,
        [site,subject,body.action==='accept'?'accepted':'refused']);
      if(!rowCount) fail(409,'Demande déjà traitée.');
      if(body.action==='accept') {
        const {rows:named}=await db.query(`INSERT INTO mbc_sites.membership VALUES ($1,$2,'editor')
          ON CONFLICT(site,subject) DO UPDATE SET role='editor' WHERE mbc_sites.membership.role='member' RETURNING subject`,[site,subject]);
        if(named.length) await announce(db,cfg,user,{site,subject,change:'editor-named'});
      }
      await audit(db,site,user.subject,body.action+'-editor',{subject});
      return {ok:true};
    }
  }
  if (action === 'equipment-requests') {
    if (scope.role !== 'manager') fail(403,'Responsable de base requis.');
    if (get && !id) return equipment.list(db,site,user,true,ctx.query?.before);
    if (post && id) return equipment.change(db,site,user,id,body,true);
  }
  if (post && action === 'bookings' && id) {
    if (scope.role !== 'manager' || !['accept','reject'].includes(body.action)) fail(403,'Décision réservée au responsable de cette base.');
    return bookings.change(db,site,user,id,body,cfg.pushEnabled);
  }
  if (get && action === 'pending-requests' && id) {
    if (scope.role !== 'manager') fail(403,'Responsable de base requis.');
    return pendingRequests(db,site,id,ctx.query?.before);
  }
  if (get && action === 'catalog' && id) return readService(db,site,id,ctx.query?.before);
  if (post && action === 'content-proposals' && uuid.test(id)) {
    if (scope.role !== 'manager') fail(403,'Responsable de base requis.');
    return decideContent(db,site,id,user,body.action);
  }
  if (action === 'notices' && !scope.notices_enabled) fail(403, 'Les annonces sont désactivées.');
  if (get && action === 'desk' && !id) {
    const {
      rows: drafts
    } = await db.query(`SELECT d.id,d.menu_date::text AS date,d.meal,d.courses,d.version,d.sender,m.draft_id AS previous
      FROM mbc_sites.draft d LEFT JOIN mbc_sites.menu m ON m.site=d.site AND m.menu_date=d.menu_date
      WHERE d.site=$1 AND d.status='pending' ORDER BY d.menu_date,d.id LIMIT 100`, [site]);
    const {
      rows: history
    } = await db.query(`SELECT at,actor,action,detail FROM mbc_sites.audit WHERE site=$1
      AND ($2 OR action IN ('received','save','publish','reject','submit-notice','save-notice','publish-notice','reject-notice'))
      ORDER BY id DESC LIMIT 50`, [site, scope.role === 'manager']);
    const {
      rows: notices
    } = await db.query("SELECT id,title,body,version,prepared,show_notice,send_push,event_date::text,mail_sender,prepared AND author<>$2 AS reviewable FROM mbc_sites.notice WHERE site=$1 AND status='pending' AND bulletin IS NULL ORDER BY updated_at", [site, user.subject]);
    return {
      services: serviceList,
      visitorPosts: scope.role === 'manager' ? Object.fromEntries((await db.query(
        "SELECT kind,count(*)::int AS count FROM mbc_sites.community_post WHERE site=$1 AND state='pending' GROUP BY kind",[site]
      )).rows.map(r=>[r.kind,r.count])) : {},
      contentProposals: scope.role === 'manager' ? (await db.query(
        `SELECT id,kind,document_id,title,summary,author<>$2 AS reviewable FROM mbc_sites.content_proposal
        WHERE site=$1 ORDER BY created_at,id`,[site,user.subject])).rows.map(p => ({...p, service: serviceList.find(s => s.code === p.kind)?.name || p.kind})) : [],
      drafts: scope.menus_enabled ? drafts.map(d => ({...d, courses: menusLib.parse(d.courses)})) : [],
      history,
      notices: scope.notices_enabled ? notices : [],
      settings: scope
    };
  }
  if (post && action === 'menus' && uuid.test(id)) return decide(db, site, user, id, body);
  if (post && action === 'menus' && !id) return assistant.publishMenus(db, site, user, body);
  if (post && action === 'content' && id) return content.change(db, site, user, id, body, cfg);
  if (post && action === 'blackouts' && !id) return content.blackout(db, site, user, body);
  if (action === 'mail-senders' && !id) return assistant.senders(db, site, user, ctx.method, body);
  if (action === 'assist' || action === 'proposals') {
    const helper = {assistant: 'assistant' in cfg ? cfg.assistant : assistant.config(process.env), pushEnabled: !!cfg.pushEnabled};
    if (post && action === 'assist' && id) return assistant.start(db, helper, site, user, id, body);
    if (get && action === 'proposals' && !id) return assistant.list(db, site, user);
    if (post && action === 'proposals' && uuid.test(id)) return assistant.decide(db, helper, site, user, id, body);
  }
  if (post && action === 'notices' && !id) {
    const note = randomUUID();
    const [show,push,day] = publications.destinations({showNotice:true,sendPush:false,...body});
    let expires = null;
    if (body.expiresAt != null) {
      const at = Date.parse(body.expiresAt);
      if (typeof body.expiresAt !== 'string' || !Number.isFinite(at) || at <= Date.now() || at > Date.now() + 366 * 86400000) fail(400, 'Date de fin d’affichage invalide.');
      expires = new Date(at).toISOString();
    }
    await db.query('INSERT INTO mbc_sites.notice(id,site,author,title,body,show_notice,send_push,event_date,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [note, site, user.subject, field(body.title, 160), field(body.body, 4000),show,push,day,expires]);
    // An editor or a manager publishes directly: no second reviewer.
    const {rows: [created]} = await db.query('SELECT * FROM mbc_sites.notice WHERE id=$1', [note]);
    await publications.release(db, cfg, site, user, created);
    await audit(db, site, user.subject, 'publish-notice', {id: note, version: 1, title: created.title, body: created.body});
    return {
      id: note
    };
  }
  // A published notice can be hidden from the app at once, or shown again, without a new review.
  if (post && action === 'notices' && uuid.test(id) && ['hide', 'show'].includes(body.action)) {
    const {rowCount} = await db.query("UPDATE mbc_sites.notice SET show_notice=$3,updated_at=now() WHERE site=$1 AND id=$2 AND status='published'", [site, id, body.action === 'show']);
    if (!rowCount) fail(404, 'Annonce publiée introuvable.');
    await audit(db, site, user.subject, body.action + '-notice', {id});
    return {ok: true};
  }
  // Everything the phone of the visual editor shows, including what the app hides (pending, hidden, expired soon).
  if (get && action === 'board' && !id) {
    const {rows: notices} = scope.notices_enabled ? await db.query(`SELECT id,title,body,status,show_notice,send_push,event_date::text,expires_at,prepared,
        author=$2 AS mine,prepared AND author<>$2 AND status='pending' AS reviewable,version,updated_at
      FROM mbc_sites.notice WHERE site=$1 AND bulletin IS NULL AND (status='pending' OR (status='published' AND (expires_at IS NULL OR expires_at>now())))
      ORDER BY updated_at DESC LIMIT 60`, [site, user.subject]) : {rows: []};
    const {rows: menus} = scope.menus_enabled ? await db.query(`SELECT menu_date::text AS date,meal,courses FROM mbc_sites.menu WHERE site=$1
      AND menu_date BETWEEN (now() AT TIME ZONE $2)::date-1 AND (now() AT TIME ZONE $2)::date+21 ORDER BY menu_date`, [site, scope.timezone]) : {rows: []};
    // Each Strapi read is isolated: a missing table must not abort the whole transaction.
    const strapi = async kind => {
      await db.query('SAVEPOINT board_read');
      try { const r = await records(db, site, kind); await db.query('RELEASE SAVEPOINT board_read'); return r.items; }
      catch { await db.query('ROLLBACK TO SAVEPOINT board_read'); return []; }
    };
    const [bulletins, events, contacts] = [await strapi('bulletins'), await strapi('events'), await strapi('contacts')];
    const {rows: [place]} = await db.query(`SELECT code,name,timezone,menus_enabled,notices_enabled,booking_limit,booking_limit_managers_exempt,
      (now() AT TIME ZONE timezone)::date::text AS today FROM mbc_sites.site WHERE code=$1`, [site]);
    return {site: place, role: scope.role, notices, menus: menus.map(m => ({...m, courses: menusLib.parse(m.courses)})), bulletins, events, contacts, admin: scope.role === 'manager' ? await content.catalog(db, site) : null};
  }
  if (post && action === 'notices' && uuid.test(id)) {
    if (!Number.isSafeInteger(body.version)) fail(400, 'Version requise.');
    const {
      rows: [note]
    } = await db.query("SELECT * FROM mbc_sites.notice WHERE site=$1 AND id=$2 AND status='pending' AND version=$3 FOR UPDATE", [site, id, body.version]);
    if (!note) fail(409, 'Annonce indisponible ou modifiée.');
    if (body.action === 'prepare' && (!note.prepared || note.author === user.subject)) return publications.prepare(db,site,user,note,body);
    // A mail draft can be shaped and published in one step by the same person.
    if (body.action === 'publish' && !note.prepared && typeof body.title === 'string') {
      await publications.prepare(db,site,user,note,body);
      Object.assign(note, (await db.query('SELECT * FROM mbc_sites.notice WHERE id=$1', [id])).rows[0]);
    }
    if (!note.prepared && body.action!=='reject') fail(403,'Mettez en forme ce courriel avant de le publier.');
    if (body.action === 'save' && note.author === user.subject) {
      await db.query('UPDATE mbc_sites.notice SET title=$1,body=$2,version=version+1,updated_at=now() WHERE id=$3', [field(body.title, 160), field(body.body, 4000), id]);
    } else if (body.action === 'publish') {
      await publications.release(db, cfg, site, user, note);
    } else if (body.action === 'reject') {
      await db.query("UPDATE mbc_sites.notice SET reviewer=$1,status='rejected',updated_at=now() WHERE id=$2", [user.subject, id]);
    } else fail(403, 'Action indisponible pour cette annonce.');
    await audit(db, site, user.subject, body.action + '-notice', {
      id,
      version: note.version,
      title: note.title,
      body: note.body
    });
    return {
      ok: true
    };
  }
  await role(db, site, user, ['manager']);
  if (post && action === 'settings' && !id) {
    if (typeof body.menusEnabled !== 'boolean' || typeof body.noticesEnabled !== 'boolean') fail(400, 'Modules invalides.');
    const timezone = field(body.timezone, 100);
    const {
      rows
    } = await db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [timezone]);
    if (!rows.length) fail(400, 'Fuseau horaire inconnu.');
    await db.query('UPDATE mbc_sites.site SET timezone=$1,menus_enabled=$2,notices_enabled=$3 WHERE code=$4', [timezone, body.menusEnabled, body.noticesEnabled, site]);
    await audit(db, site, user.subject, 'settings', {
      timezone,
      menus: body.menusEnabled,
      notices: body.noticesEnabled
    });
    return {
      ok: true
    };
  }
  if (post && action === 'booking-settings' && !id) {
    if (scope.role !== 'manager') fail(403, 'Responsable de base requis.');
    const limit = Number(body.limit);
    if (!Number.isInteger(limit) || limit < 0 || limit > 50 || typeof body.managersExempt !== 'boolean') fail(400, 'Réglage invalide.');
    await db.query('UPDATE mbc_sites.site SET booking_limit=$1,booking_limit_managers_exempt=$2 WHERE code=$3', [limit, body.managersExempt, site]);
    await audit(db, site, user.subject, 'booking-settings', {limit, managersExempt: body.managersExempt});
    return {ok: true};
  }
  if (get && action === 'members' && !id) {
    const {
      rows
    } = await db.query(`SELECT m.subject,m.role,m.joined_at,coalesce(h.email,r.email) AS email FROM mbc_sites.membership m
      LEFT JOIN mbc_sites.access_request r ON r.site=m.site AND r.subject=m.subject
      LEFT JOIN mbc_sites.management_request h ON h.site=m.site AND h.subject=m.subject
      WHERE m.site=$1 ORDER BY email,m.subject`, [site]);
    const known = await emails(db, rows.map(r => r.subject));
    return rows.map(r => ({...r, email: known[r.subject] || r.email || null}))
      .sort((a, b) => String(a.email || '~').localeCompare(String(b.email || '~'), 'fr'));
  }
  if (post && action === 'members' && !id && typeof body.email === 'string') {
    // Adds a person by the address of their app account: they must have signed in once with ProConnect.
    if (!['member', 'editor'].includes(body.role)) fail(400, 'Rôle inconnu.');
    const email = field(body.email, 254).trim().toLowerCase();
    const {rows: [found]} = (await db.query("SELECT to_regclass('public.up_users') IS NOT NULL AS ok")).rows[0].ok
      ? await db.query('SELECT document_id FROM public.up_users WHERE lower(email)=$1 AND confirmed AND NOT coalesce(blocked,false) ORDER BY id LIMIT 1', [email])
      : {rows: []};
    if (!found) fail(404, 'Aucun compte avec cette adresse. La personne doit d’abord se connecter une fois à l’application.');
    const subject = 'strapi:' + found.document_id;
    if (subject === user.subject) fail(403, 'Vous ne pouvez pas changer votre propre rôle.');
    const {rows: [before]} = await db.query('SELECT role FROM mbc_sites.membership WHERE site=$1 AND subject=$2', [site, subject]);
    const {rows} = await db.query(`INSERT INTO mbc_sites.membership VALUES ($1,$2,$3)
      ON CONFLICT(site,subject) DO UPDATE SET role=excluded.role WHERE mbc_sites.membership.role<>'manager' RETURNING subject`, [site, subject, body.role]);
    if (!rows.length) fail(409, 'Cette personne est responsable de la base.');
    if (body.role === 'editor' && before?.role !== 'editor') await announce(db, cfg, user, {site, subject, change: 'editor-named'});
    if (body.role === 'member' && before?.role === 'editor') await announce(db, cfg, user, {site, subject, change: 'editor-removed'});
    await db.query(`UPDATE mbc_sites.access_request SET status='accepted' WHERE site=$1 AND subject=$2 AND status='pending'`, [site, subject]);
    await audit(db, site, user.subject, 'membership', {subject, role: body.role});
    return {ok: true};
  }
  if (post && action === 'members' && !id) {
    const subject = field(body.subject, 1024);
    if (subject === user.subject || (body.role === 'editor' && !await account(db, subject)) || !['member', 'editor', 'revoke'].includes(body.role)) fail(403, 'Délégation refusée.');
    // Managers are appointed centrally. A local manager can delegate editing to an existing member.
    const args = [site, subject];
    const {rows: [before]} = await db.query('SELECT role FROM mbc_sites.membership WHERE site=$1 AND subject=$2', args);
    const {
      rows
    } = body.role === 'revoke' ? await db.query("DELETE FROM mbc_sites.membership WHERE site=$1 AND subject=$2 AND role<>'manager' RETURNING subject", args) : await db.query("UPDATE mbc_sites.membership SET role=$3 WHERE site=$1 AND subject=$2 AND role<>'manager' RETURNING subject", [...args, body.role]);
    if (!rows.length) fail(409, 'Affectation indisponible.');
    if (body.role === 'revoke') await db.query('DELETE FROM mbc_sites.access_request WHERE site=$1 AND subject=$2', args);
    if (body.role === 'editor' && before?.role !== 'editor') await announce(db, cfg, user, {site, subject, change: 'editor-named'});
    if (body.role !== 'editor' && before?.role === 'editor') await announce(db, cfg, user, {site, subject, change: 'editor-removed'});
    await audit(db, site, user.subject, 'membership', {
      subject,
      role: body.role
    });
    return {
      ok: true
    };
  }
  if (get && action === 'requests' && !id) {
    const {
      rows
    } = await db.query("SELECT subject,email FROM mbc_sites.access_request WHERE site=$1 AND status='pending' ORDER BY email", [site]);
    return rows;
  }
  if (post && action === 'requests' && !id) {
    if (!['accept', 'refuse'].includes(body.action)) fail(400, 'Décision invalide.');
    const subject = field(body.subject, 1024);
    const {
      rowCount
    } = await db.query("UPDATE mbc_sites.access_request SET status=$1 WHERE site=$2 AND subject=$3 AND status='pending'", [body.action === 'accept' ? 'accepted' : 'refused', site, subject]);
    if (!rowCount) fail(409, 'Demande déjà traitée.');
    if (body.action === 'accept') await db.query("INSERT INTO mbc_sites.membership VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [site, subject]);
    await audit(db, site, user.subject, body.action + '-access', {
      subject
    });
    return {
      ok: true
    };
  }
  fail(404, 'Page introuvable.');
}
module.exports = {
  dispatch
};
