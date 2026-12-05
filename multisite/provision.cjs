// Explicit operator commands, using an independently selected pilot PostgreSQL connection.
const {
  readFileSync
} = require('node:fs');
const {
  join
} = require('node:path');
const {
  hash
} = require('./store.cjs');

async function run() {
  const [command, site, value, extra] = process.argv.slice(2);
  if (!process.env.MBC_SITES_DATABASE_URL) throw new Error('MBC_SITES_DATABASE_URL requis.');
  if (!['init', 'site', 'suspend', 'resume', 'manager', 'source', 'publication-source', 'disable-source', 'import-menus', 'attach-content', 'cleanup'].includes(command)) throw new Error('Commande inconnue.');
  const {
    Client
  } = require('pg');
  const client = new Client({
    connectionString: process.env.MBC_SITES_DATABASE_URL
  });
  await client.connect();
  try {
    if (command === 'init') {
      await client.query(readFileSync(join(__dirname, 'schema.sql'), 'utf8'));
      return;
    }
    await client.query('BEGIN');
    if (command === 'cleanup') {
      for (const table of ['login_attempt', 'ticket', 'session']) await client.query('DELETE FROM mbc_sites.' + table + ' WHERE expires<=now()');
    } else {
      if (!/^[a-z0-9-]{1,48}$/.test(site || '')) throw new Error('Code de base requis.');
      if (command === 'site') {
        if (!value?.trim()) throw new Error('Nom requis.');
        await client.query('INSERT INTO mbc_sites.site(code,name) VALUES ($1,$2) ON CONFLICT(code) DO UPDATE SET name=excluded.name', [site, value]);
      } else if (command === 'suspend' || command === 'resume') {
        const {
          rowCount
        } = await client.query('UPDATE mbc_sites.site SET active=$1 WHERE code=$2', [command === 'resume', site]);
        if (!rowCount) throw new Error('Base introuvable.');
      } else if (command === 'manager') {
        // Appoint only an identity that has already requested membership at this site.
        const {
          rowCount
        } = await client.query(`INSERT INTO mbc_sites.membership(site,subject,role)
          SELECT site,subject,'manager' FROM mbc_sites.access_request WHERE site=$1 AND subject=$2 AND subject NOT LIKE 'strapi:%'
          ON CONFLICT(site,subject) DO UPDATE SET role='manager'`, [site, value]);
        if (!rowCount) throw new Error('Demande nominative introuvable.');
        await client.query("UPDATE mbc_sites.access_request SET status='accepted' WHERE site=$1 AND subject=$2", [site, value]);
      } else if (command === 'attach-content') {
        await require('./services.cjs').attachContent(client, site, value, extra);
      } else if (command === 'source' || command === 'publication-source') {
        const token = process.env.MBC_SITES_SOURCE_TOKEN;
        if (!/^[A-Za-z0-9_-]{43,128}$/.test(token || '')) throw new Error('Un jeton aléatoire de dépôt est requis.');
        if (!/^[A-Za-z0-9_-]{43}$/.test(extra || '')) throw new Error('Clé publique Ed25519 du Worker requise (coordonnée x du JWK).');
        await client.query('INSERT INTO mbc_sites.mail_source(token_hash,site,sender,worker_public_key,publications_enabled) VALUES ($1,$2,$3,$4,$5)', [hash(token), site, value, extra, command === 'publication-source']);
      } else if (command === 'disable-source') {
        await client.query('UPDATE mbc_sites.mail_source SET enabled=false WHERE site=$1 AND sender=$2', [site, value]);
      } else if (command === 'import-menus') {
        // Import as drafts. No publication hooks and no writes to the legacy tables.
        if (extra || !['preview', 'apply'].includes(value)) throw new Error('Choisir preview ou apply.');
        const sql = readFileSync(join(__dirname, 'import-menus.sql'), 'utf8');
        const {
          rowCount
        } = await client.query(sql, [site]);
        console.log(rowCount + ' nouveaux menus');
        if (value === 'preview') {
          await client.query('ROLLBACK');
          return;
        }
      }
      await client.query('INSERT INTO mbc_sites.audit(site,actor,action,detail) VALUES ($1,current_user,$2,$3)', [site, 'operator-' + command, JSON.stringify({
        value
      })]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
if (require.main === module) run().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
