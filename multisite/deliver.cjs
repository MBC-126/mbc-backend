// Poll only the pilot outbox. Recheck the recipient's current session and membership before delivery.

async function deliver(db, send) {
  const {
    rows: [job]
  } = await db.query(`SELECT q.notice,q.device,n.site,s.subject FROM mbc_sites.delivery q
    JOIN mbc_sites.notice n ON n.id=q.notice AND n.status='published'
    JOIN mbc_sites.site b ON b.code=n.site AND b.active AND b.notices_enabled
    JOIN mbc_sites.device d ON d.token=q.device AND d.session_hash=q.session_hash
    JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND s.expires>now() AND NOT s.revoked
    JOIN mbc_sites.membership m ON m.subject=s.subject AND m.site=n.site
    WHERE q.sent_at IS NULL AND q.attempts<5 AND q.due<=now()
    ORDER BY q.due LIMIT 1 FOR UPDATE OF q SKIP LOCKED FOR SHARE OF b,d,s,m`);
  if (!job) return deliverBooking(db,send);
  if (job.subject.startsWith('strapi:')) {
    const {rows} = await db.query("SELECT 1 FROM up_users WHERE document_id=$1 AND confirmed AND NOT blocked AND provider='proconnect' FOR SHARE",
      [job.subject.slice('strapi:'.length)]);
    if (!rows.length) {
      await db.query('DELETE FROM mbc_sites.delivery WHERE notice=$1 AND device=$2', [job.notice, job.device]);
      return true;
    }
  }
  try {
    await send({
      token: job.device,
      notification: {
        title: 'Ma Base Connectée',
        body: 'Une annonce est disponible dans votre espace.'
      },
      data: {
        noticeId: job.notice, site: job.site, type: 'notice'
      },
      android: {
        collapseKey: job.notice,
        notification: {
          tag: job.notice
        }
      },
      apns: {
        headers: {
          'apns-collapse-id': job.notice
        }
      }
    });
  } catch (e) {
    if (e.code === 'messaging/registration-token-not-registered') {
      await db.query('DELETE FROM mbc_sites.device WHERE token=$1', [job.device]);
    } else {
      await db.query("UPDATE mbc_sites.delivery SET attempts=attempts+1,due=now()+interval '1 minute'*(attempts+1) WHERE notice=$1 AND device=$2", [job.notice, job.device]);
    }
    return true;
  }
  await db.query('UPDATE mbc_sites.delivery SET sent_at=now() WHERE notice=$1 AND device=$2', [job.notice, job.device]);
  return true;
}

async function deliverBooking(db,send) {
  const {rows:[q]} = await db.query(`SELECT q.document_id,q.status,q.device,q.subject,q.site
    FROM mbc_sites.booking_delivery q JOIN mbc_sites.site b ON b.code=q.site AND b.active
    JOIN mbc_sites.device d ON d.token=q.device AND d.session_hash=q.session_hash
    JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND s.subject=q.subject AND s.expires>now() AND NOT s.revoked
    WHERE q.sent_at IS NULL AND q.attempts<5 AND q.due<=now()
    ORDER BY q.due LIMIT 1 FOR UPDATE OF q SKIP LOCKED FOR SHARE OF b,s,d`);
  if (!q) return deliverMessage(db,send);
  const args=[q.document_id,q.status,q.device];
  // The owner may have cancelled or the support team may have corrected an assignment since enqueueing.
  const {rows} = await db.query(`SELECT 1 FROM public.reservations r
    JOIN public.reservations_infrastructure_lnk i ON i.reservation_id=r.id
    JOIN public.infrastructures p ON p.id=i.infrastructure_id
    JOIN mbc_sites.content_site c ON c.document_id=p.document_id AND c.kind='infrastructures'
    WHERE r.document_id=$1 AND r.etat_reservation=$2 AND r.end_time>now() AND c.site=$3 AND
      (EXISTS (SELECT 1 FROM mbc_sites.booking_owner o WHERE o.document_id=r.document_id AND o.subject=$4 AND o.site=c.site)
       OR EXISTS (SELECT 1 FROM public.reservations_user_lnk l JOIN public.up_users u ON u.id=l.user_id
          WHERE l.reservation_id=r.id AND 'strapi:'||u.document_id=$4 AND NOT u.blocked AND u.confirmed))
      AND ($4 NOT LIKE 'strapi:%' OR EXISTS (SELECT 1 FROM public.up_users u
           WHERE 'strapi:'||u.document_id=$4 AND NOT blocked AND confirmed AND provider='proconnect'))
    FOR SHARE OF r,c`,[q.document_id,q.status,q.site,q.subject]);
  if (!rows.length) {
    await db.query('DELETE FROM mbc_sites.booking_delivery WHERE document_id=$1 AND status=$2 AND device=$3',args);
    return true;
  }
  try {
    await send({token:q.device,notification:{title:'Ma Base Connectée',body:'Une réponse à votre demande de réservation est disponible.'},
      data:{type:'booking',site:q.site},android:{collapseKey:q.document_id,notification:{tag:q.document_id}},
      apns:{headers:{'apns-collapse-id':q.document_id}}});
    await db.query('UPDATE mbc_sites.booking_delivery SET sent_at=now() WHERE document_id=$1 AND status=$2 AND device=$3',args);
  } catch(e) {
    if (e.code==='messaging/registration-token-not-registered') await db.query('DELETE FROM mbc_sites.device WHERE token=$1',[q.device]);
    else await db.query("UPDATE mbc_sites.booking_delivery SET attempts=attempts+1,due=now()+interval '1 minute'*(attempts+1) WHERE document_id=$1 AND status=$2 AND device=$3",args);
  }
  return true;
}

// The lock screen shows the function and the base only, never the sender's name or the text.
async function deliverMessage(db,send) {
  const {rows:[q]} = await db.query(`SELECT q.message,q.device,q.subject,c.id AS conversation,c.site,c.function_label,b.name
    FROM mbc_sites.message_delivery q
    JOIN mbc_sites.conversation_message m ON m.id=q.message
    JOIN mbc_sites.conversation c ON c.id=m.conversation AND q.subject IN (c.agent_subject,c.referent_subject) AND q.subject<>m.author
    JOIN mbc_sites.site b ON b.code=c.site AND b.active
    JOIN mbc_sites.device d ON d.token=q.device AND d.session_hash=q.session_hash
    JOIN mbc_sites.session s ON s.token_hash=d.session_hash AND s.subject=q.subject AND s.kind='mobile' AND s.expires>now() AND NOT s.revoked
    WHERE q.sent_at IS NULL AND q.attempts<5 AND q.due<=now()
    ORDER BY q.due LIMIT 1 FOR UPDATE OF q SKIP LOCKED FOR SHARE OF b,s,d`);
  if (!q) return false;
  const args=[q.message,q.device];
  if (q.subject.startsWith('strapi:')) {
    const {rows} = await db.query("SELECT 1 FROM up_users WHERE document_id=$1 AND confirmed AND NOT blocked AND provider='proconnect' FOR SHARE",
      [q.subject.slice('strapi:'.length)]);
    if (!rows.length) {
      await db.query('DELETE FROM mbc_sites.message_delivery WHERE message=$1 AND device=$2',args);
      return true;
    }
  }
  try {
    await send({token:q.device,notification:{title:'Ma Base Connectée',body:'Nouveau message · '+q.function_label+' · '+q.name},
      data:{type:'message',site:q.site,conversation:q.conversation},
      android:{collapseKey:q.conversation,notification:{tag:q.conversation}},apns:{headers:{'apns-collapse-id':q.conversation}}});
    await db.query('UPDATE mbc_sites.message_delivery SET sent_at=now() WHERE message=$1 AND device=$2',args);
  } catch(e) {
    if (e.code==='messaging/registration-token-not-registered') await db.query('DELETE FROM mbc_sites.device WHERE token=$1',[q.device]);
    else await db.query("UPDATE mbc_sites.message_delivery SET attempts=attempts+1,due=now()+interval '1 minute'*(attempts+1) WHERE message=$1 AND device=$2",args);
  }
  return true;
}

async function run() {
  if (process.env.MBC_SITES_PUSH_ENABLED !== 'true' || !process.env.MBC_SITES_DATABASE_URL || !process.env.MBC_SITES_FIREBASE_CREDENTIALS || !process.env.MBC_SITES_FIREBASE_PROJECT) throw new Error('Configuration explicite du projet de notification pilote requise.');
  const account = JSON.parse(require('node:fs').readFileSync(process.env.MBC_SITES_FIREBASE_CREDENTIALS, 'utf8'));
  if (account.project_id !== process.env.MBC_SITES_FIREBASE_PROJECT) throw new Error('Projet Firebase incohérent.');
  const {
    initializeApp,
    cert
  } = require('firebase-admin/app');
  const {
    getMessaging
  } = require('firebase-admin/messaging');
  const app = initializeApp({
    credential: cert(account)
  }, 'mbc-sites');
  const db = new (require('pg').Client)({
    connectionString: process.env.MBC_SITES_DATABASE_URL
  });
  await db.connect();
  try {
    for (let i = 0; i < 100; i++) {
      await db.query('BEGIN');
      try {
        const processed = await deliver(db, msg => getMessaging(app).send(msg));
        await db.query('COMMIT');
        if (!processed) break;
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await db.end();
  }
}
if (require.main === module) run().catch(() => {
  console.error('Traitement des notifications du pilote interrompu.');
  process.exitCode = 1;
});
module.exports = {
  deliver
};
