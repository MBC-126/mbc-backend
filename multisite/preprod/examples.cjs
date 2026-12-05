// These rows belong only to the dedicated staging database. Use SQL to avoid legacy notification hooks.
const {createHash} = require('node:crypto');
async function seedExamples(trx, site) {
  const label = site === 'recette-a' ? 'A' : 'B';
  const suffix = '';
  const today = trx.raw('current_date');
  // Install one dated example per base. A restart must preserve later editorial decisions.
  const fixtureId = type => createHash('sha256').update('mbc-example/'+type+'/'+site).digest('hex').slice(0,32);
  const meal = label === 'A' ? 'Poulet rôti et légumes de saison' : 'Gratin de légumes et riz';
  const draft = await trx.raw(`INSERT INTO mbc_sites.draft(id,site,sender,message_id,menu_date,meal,status)
    VALUES (?::uuid,?,'recette','menu-demonstration',current_date,?,'published')
    ON CONFLICT (id) DO NOTHING RETURNING id`, [fixtureId('menu'),site,meal]);
  if (draft.rows.length) await trx.raw(`INSERT INTO mbc_sites.menu(site,menu_date,meal,draft_id)
    VALUES (?,current_date,?,?::uuid) ON CONFLICT (site,menu_date) DO NOTHING`, [site,meal,fixtureId('menu')]);
  await trx.raw(`INSERT INTO mbc_sites.notice(id,site,author,reviewer,title,body,status)
    VALUES (?::uuid,?,'recette-auteur','recette-relecteur',?,?,'published') ON CONFLICT (id) DO NOTHING`,
    [fixtureId('notice'),site,'Accueil des visiteurs'+suffix,'Le point accueil vous renseigne sur les services de la base.']);
  const entries = [
    ['carpools','carpools',{departure_location:'Gare '+label, arrival_location:'Accueil '+label, trip_type:'offre', departure_time:trx.raw("now() + interval '1 day'"), is_recurring:true, etat_covoiturage:'active', available_seats:2, description:'Trajet de démonstration.'}],
    ['infrastructures','infrastructures',{name:'Salle polyvalente'+suffix, description:'Espace de démonstration.', type:'salle',capacity:24,is_active:true,is_free_access:true}],
    ['marketplace','announcements',{title:'Vélo de ville'+suffix,description:'Petite annonce de démonstration.',category:'Autre',etat:'disponible',price:'60 €'}],
    ['equipment','equipments',{name:'Vidéoprojecteur'+suffix,description:'Prêt de démonstration.',category:'Multimédia',status:'disponible',condition:'bon',mode:'pret',quantity:1}],
    ['events','events',{name:'Accueil des arrivants'+suffix,date:today,time:'09:00',location:'Accueil '+label,is_recurring:true,recurrence_pattern:'weekly',is_active:true}],
    ['bulletins','important_announcements',{title:'Bienvenue sur la base'+suffix,content:'Consultez les services disponibles pendant votre séjour.',is_active:true}],
    ['contacts','emergency_contacts',{title:'Accueil'+suffix,number:'Poste fictif'}],
    ['alerts','emergency_alerts',{title:'Exercice fictif'+suffix,message:'Donnée de recette, aucune intervention.',severity:'low',category:'autre',is_active:true}]
  ];
  for (const [kind, table, data] of entries) {
    const doc = createHash('sha256').update('mbc-staging-example-v1/'+site+'/'+kind).digest('hex').slice(0,24);
    if (await trx.withSchema('mbc_sites').from('content_site').where({kind,document_id:doc}).first()) continue;
    await trx.withSchema('public').into(table).insert({...data,document_id:doc,created_at:trx.fn.now(),updated_at:trx.fn.now(),published_at:trx.fn.now()});
    await trx.withSchema('mbc_sites').into('content_site').insert({site,kind,document_id:doc});
  }
  // Give each staging site a reservable room alongside its free-access facility.
  const roomDoc = fixtureId('reservable-room').slice(0,24);
  if (!await trx('infrastructures').where({document_id:roomDoc}).first()) {
    const [room] = await trx('infrastructures').insert({document_id:roomDoc,name:'Salle de réunion',type:'salle',
      location:'Accueil',is_active:true,is_free_access:false,published_at:trx.fn.now(),created_at:trx.fn.now(),updated_at:trx.fn.now()}).returning('id');
    const [rules] = await trx('components_infrastructure_booking_rules').insert({open_days:'[1,2,3,4,5]',
      open_hours:'[{"start":"08:00","end":"18:00"}]',min_duration_min:30,max_duration_min:120,lead_time_min:60,cooldown_min:0}).returning('id');
    await trx('infrastructures_cmps').insert({entity_id:room.id,cmp_id:rules.id,component_type:'infrastructure.booking-rules',field:'bookingRules',order:1});
    await trx.withSchema('mbc_sites').into('content_site').insert({kind:'infrastructures',document_id:roomDoc,site});
  }
}
module.exports = {seedExamples};
