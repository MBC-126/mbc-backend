// Run separately for each mobile checkout, with react-test-renderer matching its installed React.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createRequire} = require('node:module');
const path = require('node:path');
const crypto = require('node:crypto');
const {JSDOM} = require('jsdom');
const {PGlite} = require('@electric-sql/pglite');
const {dispatch} = require('../api.cjs');
const {hash} = require('../store.cjs');

async function run(appRoot, rendererRoot, strategy) {
  const historical = strategy === 'strapi';
  const staging = strategy === 'recette';
  const fromApp = createRequire(path.resolve(appRoot, 'package.json'));
  const fromRenderer = createRequire(path.resolve(rendererRoot, 'package.json'));
  const React = fromRenderer('react');
  const renderer = fromRenderer('react-test-renderer');
  const ts = fromApp('typescript');
  assert.equal(React.version, fromApp('react/package.json').version);

  const db = new PGlite();
  const storage = new Map();
  const origin = staging ? 'https://app-cab76311-7860-480f-b5dd-d825f638108a.cleverapps.io' : 'https://pilot.example.invalid';
  const password = crypto.randomBytes(30).toString('base64url');
  const expires = Math.floor(Date.now()/1000)+3600;
  const tokens = {};
  const context = {online:true};
  const events = {};
  const requests = [];
  let tree;
  let onlineProfile = false;
  let legacyDirectory = false;
  await db.exec(readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));

  async function call(route, who, body) {
    const isMobile = ['agent','responsable'].includes(who);
    const url = new URL('/multisite'+route, origin);
    const ctx = {
      method: body ? 'POST' : 'GET', path:url.pathname, query:Object.fromEntries(url.searchParams), request:{body},
      get: name => name==='origin' ? origin : name==='authorization' && isMobile ? 'Bearer '+tokens[who] : '',
      cookies:{get:()=>tokens[who]}
    };
    return db.transaction(tx => dispatch(ctx,{
      query:async (sql,args)=>{const r=await tx.query(sql,args); return {...r,rowCount:r.affectedRows};}
    },{origin,centralSubjects:['central'], testAccounts:staging,
      verifyStrapi: async token => { assert.equal(token,tokens.agent); return {id:1,exp:expires}; }
    }));
  }

  async function feedMenu(site, name) {
    const id = crypto.randomUUID();
    await db.query("INSERT INTO mbc_sites.draft(id,site,sender,message_id,menu_date,meal,status) VALUES ($1,$2,'fixture','fixture',current_date,$3,'published')",[id,site,name]);
    await db.query('INSERT INTO mbc_sites.menu VALUES ($1,current_date,$2,$3)',[site,name,id]);
  }
  // A fresh page uses the HTML and script shipped by Strapi. All writes go through dispatch.
  async function openPortal(who, site) {
    const dom = new JSDOM(readFileSync(path.join(__dirname, '../web/index.html'), 'utf8'), {
      url: origin + '/multisite/', runScripts: 'outside-only'
    });
    const {window} = dom;
    const {document} = window;
    window.fetch = async (url, options) => {
      assert.ok(url.startsWith('/multisite/'));
      const data = options.body ? JSON.parse(options.body) : undefined;
      const result = await call(url.slice('/multisite'.length), who, data);
      return {ok: true, json: async () => result};
    };
    window.confirm = () => true;
    await window.eval(readFileSync(path.join(__dirname, '../web/portal.js'), 'utf8'));
    const selector = document.querySelector('#site');
    if (site) {
      selector.value = site;
      assert.equal(selector.value, site);
      await selector.onchange();
    }
    const assertReady = () => assert.equal(document.querySelector('#status').textContent, '');
    assertReady();
    return {
      async group(name) {
        const tab=[...document.querySelectorAll('nav button')].find(el=>el.dataset.group===name);
        assert.ok(tab,name);await tab.onclick();assertReady();
      },
      field(label, value) {
        const target = [...document.querySelectorAll('label')].find(node => node.firstChild?.textContent === label);
        assert.ok(target, label);
        target.querySelector('input,select').value = value;
      },
      async click(title, article) {
        const card = [...document.querySelectorAll('article')].find(node => node.querySelector('h3').textContent === article);
        assert.ok(card, article);
        const button = [...card.querySelectorAll('button')].find(node => node.textContent === title);
        assert.ok(button, title);
        await button.onclick();
        if (title === 'Envoyer ma demande') assert.match(card.textContent,/Demande en attente · Base B/);
        else assertReady();
      },
      close: () => window.close()
    };
  }
  const secureStore = {
    getItemAsync: async key => storage.get(key) || null,
    setItemAsync: async (key,value) => { storage.set(key,value); },
    deleteItemAsync: async key => { storage.delete(key); }
  };
  const reactNative = {
    useWindowDimensions:()=>({height:850,width:390}),BackHandler:{addEventListener:()=>({remove(){}})},
    AppState:{addEventListener:(_,callback)=>{events.foreground=callback;return {remove(){}};}},
    Linking:{openURL:async url=>{events.openedURL=url;},getInitialURL:async()=>null,addEventListener:()=>({remove(){}})},
    StyleSheet:{create:s=>s},Platform:{OS:path.basename(appRoot).includes('ANDROID')?'android':'ios'}
  };
  for(const name of ['Text','View','ScrollView','Button','Pressable','TextInput','ActivityIndicator','StatusBar','Image']) reactNative[name]=name;

  async function fetchPilot(url,options) {
    if (staging && url === origin+'/api/auth/local') {
      assert.equal(options.method,'POST');
      assert.deepEqual(JSON.parse(options.body),{identifier:'test-agent',password});
      return {ok:true,json:async()=>({jwt:tokens.agent})};
    }
    assert.equal(options.headers.Authorization,'Bearer '+tokens.agent);
    assert.ok(url.startsWith(origin+'/multisite/'));
    if (!context.online) throw new TypeError('offline');
    const route=url.slice((origin+'/multisite').length);
    requests.push(route);
    try {
      const result=await call(route,'agent',options.body && JSON.parse(options.body));
      if (route === '/me') {
        onlineProfile = true;
        if (legacyDirectory) {
          delete result.openSites;
          delete result.services;
        }
      }
      return {ok:true,json:async()=>result};
    } catch(e) { if(!e.status) throw e; return {ok:false,status:e.status,json:async()=>({error:e.message})}; }
  }
  const dependencies = {
    '../context/ThemeContext':{ThemeProvider:({children})=>children,useTheme:()=>({colors:{},isDark:false})},
    'expo-linear-gradient':{LinearGradient:'LinearGradient'},'./icons/RoundelFrance':()=>null,
    'phosphor-react-native':new Proxy({}, {get:(_,name)=>String(name)}),
    react:React,'react-native':reactNative,'react-native-safe-area-context':{SafeAreaView:'SafeAreaView',SafeAreaProvider:'SafeAreaProvider'},
    'expo-crypto':{randomUUID:crypto.randomUUID,CryptoDigestAlgorithm:{SHA256:'sha256'},digestStringAsync:async(_,s)=>hash(s)},
    'expo-secure-store':secureStore,'expo-web-browser':{},
    '@react-native-community/netinfo':{addEventListener:cb=>{events.network=cb;cb({isConnected:true});return ()=>{};}}
  };
  function component(name, envOrigin = origin, named=false, extension='tsx') {
    const source = readFileSync(path.resolve(appRoot,'src/components/'+name+'.'+extension),'utf8');
    const compiled = ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    const exported={};
    new Function('require','exports','process','fetch',compiled)(name=>{
      assert.ok(Object.hasOwn(dependencies,name),'Unexpected dependency '+name);
      return dependencies[name];
    },exported,{env:{EXPO_PUBLIC_MBC_SITES_ORIGIN:envOrigin}},fetchPilot);
    return named ? exported : exported.default;
  }
  dependencies['../utils/directorySearch'] = component('../utils/directorySearch',origin,true,'ts');
  dependencies['../../assets/ba126.png'] = 3;
  dependencies['../../assets/ba113.jpg'] = 4;
  dependencies['../config/discoveryAirBases'] = component('../config/discoveryAirBases',origin,true,'ts');
  const {displaySite} = dependencies['../config/discoveryAirBases'];
  assert.equal(displaySite({code:'recette-a', name:'Base de recette A'}).name,'Base aérienne 126 · Ventiseri-Solenzara');
  assert.equal(displaySite({code:'recette-a', name:'Site personnalisé'}).name,'Site personnalisé');
  dependencies['./SitePresentation'] = component('SitePresentation',origin,true);
  dependencies['@react-native-community/datetimepicker']='DateTimePicker';
  dependencies['./SiteInbox'] = component('SiteInbox',origin,true);
  dependencies['./SiteCommunity'] = component('SiteCommunity',origin,true);
  dependencies['./SiteEquipment'] = component('SiteEquipment',origin,true);
  dependencies['./SiteNotificationSettings'] = component('SiteNotificationSettings',origin,true);
  dependencies['./SiteBookings'] = component('SiteBookings',origin,true);
  dependencies['../../assets/arrival-mark.png'] = 1;
  dependencies['../../assets/arrival-poster.jpg'] = 2;
  dependencies['./ArrivalScreen'] = component('ArrivalScreen',origin,true);
  let visit;
  dependencies['../context/SiteDiscoveryContext'] = {
    SiteDiscoveryProvider:({children,...props})=>{visit=props;return children;}
  };
  dependencies['../../App'] = {default:()=>React.createElement('Text',null,'Accueil de démonstration'),__esModule:true};
  const pilot = component('MultisiteApp');
  dependencies['./MultisiteApp'] = pilot;
  let tokenReads = 0;
  let loggedOut = false;
  dependencies['../context/AuthContext'] = {
    AuthProvider: ({children}) => children,
    useAuth: () => ({mode:'authenticated',isLoading:false,logout:async()=>{loggedOut=true;}})
  };
  dependencies['../config/api'] = {
    API_CONFIG:{BASE_URL:origin},
    TokenManager:{getToken:async()=>{tokenReads++;return tokens.agent;}}
  };
  dependencies['./LoginScreen'] = () => null;
  const mobile = historical ? component('StrapiSitesApp') : staging ? component('RecetteSitesApp') : pilot;

  async function waitFor(predicate, description) {
    for(let i=0;i<250;i++) {
      if(predicate())return;
      await renderer.act(()=>new Promise(resolve=>setTimeout(resolve,10)));
    }
    throw new Error('Missing UI state: '+description);
  }
  const observer = type => tree.root.findAllByType(type);
  const text = label => observer('Text').some(n=>n.children.join('')===label);
  const button = label => observer('Pressable').find(n=>n.props.accessibilityLabel===label);
  async function press(label) {
    await waitFor(()=>button(label), label);
    const target = button(label);
    assert.ok(!target.props.disabled,'Disabled: '+label);
    await renderer.act(async()=>{await target.props.onPress();});
  }
  async function reconnect(online) {
    context.online=online;
    await renderer.act(()=>events.network({isConnected:online,isInternetReachable:online}));
  }
  global.IS_REACT_ACT_ENVIRONMENT=true;
  try {
    for(const [who,kind,subject] of [['central','portal','central'],['gestion','portal','responsable'],['responsable','mobile','responsable'],['agent','mobile','agent']]) {
      tokens[who]=crypto.randomBytes(32).toString('base64url');
      await db.query("INSERT INTO mbc_sites.session VALUES ($1,$2,$3,$4,now(),now()+interval '1 hour')",[hash(tokens[who]),subject,subject+'@example.invalid',kind]);
    }
    if (staging || historical) {
      tokens.agent = 'fixture.session.signature';
      await db.exec("CREATE TABLE up_users(id int, document_id text, email text, provider text, confirmed boolean, blocked boolean)");
      await db.query("INSERT INTO up_users VALUES (1,'test-doc','agent@example.invalid',$1,true,false)",[staging?'local':'proconnect']);
      storage.set('mbc_sites_session_v1','unrelated-historical-session');
    } else storage.set('mbc_sites_session_v1',tokens.agent);
    await db.query("INSERT INTO mbc_sites.site(code,name) VALUES ('a','Base A')");
    await db.query("INSERT INTO mbc_sites.membership VALUES ('a','responsable','manager')");
    await feedMenu('a','Menu A');
    const setup = await openPortal('central');
    setup.field('Code de la base', 'b');
    setup.field('Nom affiché', 'Base B');
    await setup.click('Créer en préparation', 'Ouvrir un espace');
    await setup.click('Ouvrir', 'Base B');
    setup.close();
    const candidate = await openPortal('gestion','a');
    candidate.field('Base à gérer','b');
    candidate.field('Habilitation souhaitée','manager');
    await candidate.click('Envoyer ma demande','Demander à gérer une base');
    candidate.close();
    const nomination = await openPortal('central');
    await nomination.click('Nommer responsable · responsable@example.invalid', 'Base B');
    nomination.close();
    const localTeam=await openPortal('gestion','b');
    await localTeam.group('Référents');
    localTeam.field('Compte de la personne','responsable');
    localTeam.field('Prénom et nom affichés','Dominique Test');
    await localTeam.click('Ajouter à cette fonction','Président des Officiers');
    localTeam.close();
    await feedMenu('b','Menu B');
    await db.exec(`CREATE TABLE emergency_contacts(id int, document_id text, title text, number text, published_at timestamptz);
      INSERT INTO emergency_contacts VALUES (1,'accueil-a','Accueil A','Poste A',now()),(2,'accueil-b','Accueil B','Poste B',now());
      INSERT INTO mbc_sites.content_site VALUES ('a','contacts','accueil-a'),('b','contacts','accueil-b');`);

    if (historical) {
      const wrongOrigin = component('StrapiSitesApp','https://other.example.invalid');
      await renderer.act(async()=>{tree=renderer.create(React.createElement(wrongOrigin));});
      assert.equal(tokenReads,0);
      assert.equal(requests.length,0);
      await renderer.act(async()=>tree.unmount());
    }
    await renderer.act(async()=>{tree=renderer.create(React.createElement(mobile));});
    if (staging) {
      await press('Choisir ma base');
      assert.ok(button('Ouvrir la base').props.disabled);
      await press('Base aérienne 113 · Saint-Dizier');
      await press('Ouvrir la base');
      await waitFor(()=>text('Accueil de démonstration'),'arrivée sur la base choisie');
      assert.equal(visit.initialIndex,1);
      await renderer.act(async()=>tree.unmount());
      await renderer.act(async()=>{tree=renderer.create(React.createElement(mobile));});
      await waitFor(()=>text('Accueil de démonstration'),'reprise de la visite');
      assert.equal(visit.initialIndex,1);
      await renderer.act(async()=>visit.onClose());
      await press('Me connecter');
      await waitFor(()=>text('Connexion de recette'),'connexion de recette');
      await renderer.act(()=>observer('TextInput')[0].props.onChangeText('test-agent'));
      await renderer.act(()=>observer('TextInput')[1].props.onChangeText(password));
      await press('Se connecter');
    }
    await waitFor(()=>text('Choisir ma base'),'premier accès');
    await press('Base B');
    await waitFor(()=>text('Menu B'),'visite sans affectation');
    await press('Mon compte');
    await press('Espace de gestion');
    assert.equal(events.openedURL,origin+'/multisite/cms/');
    await press('Retour');
    await press('Référents');
    await waitFor(()=>text('Dominique Test'),'référent désigné sur la base visitée');
    assert.ok(text('Président des Officiers'));
    await press('Retour à la base');
    assert.ok(!button('Aperçu des services'));
    assert.equal(button('Changer de base').props.accessibilityHint,'Base B');
    await db.exec(`CREATE TABLE announcements (id serial PRIMARY KEY,document_id text,title text,description text,price text,category text,location text,contact_info text,etat text,report_status text,expiration_date timestamptz,created_at timestamptz,updated_at timestamptz,published_at timestamptz);
      CREATE TABLE announcements_seller_lnk(announcement_id int,user_id int);
      CREATE TABLE files_related_mph(id int,related_type text,related_id int,file_id int,field text,"order" int);
      CREATE TABLE files(id int,url text,alternative_text text,mime text);`);
    await press('Petites annonces');await press('Déposer une annonce');
    for(const [label,value] of [['Titre','Vélo pliant'],['Prix (ex. 60 € ou gratuit)','55 €'],['Description','À retirer le matin.']]) {
      await renderer.act(()=>observer('TextInput').find(n=>n.props.accessibilityLabel===label).props.onChangeText(value));
    }
    await press('Soumettre à la validation');
    await waitFor(()=>text('En attente de validation locale'),'suivi personnel du visiteur');
    assert.equal((await call('/sites/b/services/marketplace','agent')).items.length,0);
    const panel=await openPortal('gestion','b');await panel.group('Publications des visiteurs');
    await panel.click('Publier sur cette base','Vélo pliant');panel.close();
    await press('Retour à la base');await press('Petites annonces');
    await waitFor(()=>text('Vélo pliant'),'annonce approuvée visible dans la base visitée');
    assert.equal((await call('/sites/a/services/marketplace','agent')).items.length,0);
    await press('Retour à la base');await press('Mes notifications');
    await waitFor(()=>text('Vélo pliant'),'réponse personnelle après validation');
    await press('Retour à la base');
    await press('Contacts utiles');
    await waitFor(()=>text('Accueil B'),'service de la base visitée');
    assert.ok(!text('Accueil A'));
    await press('Changer de base'); await press('Base A');
    await press('Contacts utiles');
    await waitFor(()=>text('Accueil A'),'le changement de base change le catalogue');
    assert.ok(!text('Accueil B'));
    await press('Retour à la base');
    assert.equal((await call('/me','agent')).sites.length,0);
    await assert.rejects(call('/sites/b/desk','agent'), {status:403});
    await press('Changer de base');
    assert.ok(!button('Demander l’accès') && !observer('TextInput').some(n=>n.props.accessibilityLabel==='Code de la base'));
    // A change of assignment is an administrative event, independent of browsing.
    await call('/sites/a/access','agent',{});
    const reviewerA = await openPortal('gestion','a');
    await reviewerA.click('Accepter','agent@example.invalid');
    reviewerA.close();
    await renderer.act(()=>events.foreground('active')); await press('Base A');
    await waitFor(()=>text('Menu A'),'lecture sur la base d’affectation');
    await press('Changer de base');
    assert.ok(button('Base B'));
    await assert.rejects(call('/sites/b/feed','agent'),{status:403});
    await call('/sites/b/access','agent',{});
    const reviewerB = await openPortal('gestion','b');
    await reviewerB.click('Accepter','agent@example.invalid');
    reviewerB.close();
    await renderer.act(()=>events.foreground('active')); await press('Base B');
    await waitFor(()=>text('Menu B'),'menu B');
    assert.ok(!text('Menu A'));
    await waitFor(()=>JSON.parse(storage.get('mbc_sites_offline_v1')||'null')?.site.code==='b','cache B');
    if (staging || historical) {
      assert.equal(JSON.parse(storage.get('mbc_sites_offline_v1')).sessionExpiresAt, expires*1000);
      await renderer.act(()=>tree.unmount());
      await renderer.act(async()=>{tree=renderer.create(React.createElement(mobile));});
      await waitFor(()=>text('Menu B'),'session de recette restaurée');
    }
    await reconnect(false);
    await waitFor(()=>text('Menu B') && observer('Text').some(n=>n.children.join('').includes('Hors ligne')),'cache B hors ligne');
    const lastSite = storage.get('mbc_sites_selected_v1');
    const savedMenu = storage.get('mbc_sites_offline_v1');
    const offlineReload = () => renderer.act(() => events.foreground('active'));
    storage.delete('mbc_sites_selected_v1');
    await offlineReload();
    await waitFor(() => text('offline') && !text('Menu B'), 'aucune sélection hors ligne');
    storage.set('mbc_sites_selected_v1', lastSite);
    storage.set('mbc_sites_offline_v1', JSON.stringify({...JSON.parse(savedMenu), owner:'autre-session'}));
    await offlineReload();
    await waitFor(() => text('offline') && !text('Menu B'), 'cache étranger exclu');
    storage.set('mbc_sites_offline_v1', savedMenu);
    await offlineReload();
    await waitFor(() => text('Menu B'), 'menu restauré pour la bonne session');
    const revocation = await openPortal('gestion', 'b');
    await revocation.click('Retirer l’affectation', 'agent@example.invalid');
    revocation.close();
    assert.ok(text('Menu B'),'copie hors ligne encore valide');
    const cache=JSON.parse(storage.get('mbc_sites_offline_v1'));
    storage.set('mbc_sites_offline_v1',JSON.stringify({...cache,time:Date.now()-31*60000}));
    await renderer.act(()=>events.foreground('active'));
    await waitFor(()=>!text('Menu B') && !tree.root.findAllByType('ActivityIndicator').length,'expiration hors ligne');
    onlineProfile=false;
    await reconnect(true);
    await waitFor(()=>onlineProfile && text('Menu B'),'lecture visiteur après révocation du rattachement');
    assert.ok(!(await call('/me','agent')).sites.some(site=>site.code==='b'));
    await assert.rejects(call('/sites/b/feed','agent'),{status:403});
    assert.ok(!requests.some(route=>route.endsWith('/access')));
    if (staging) {
      await press('Mon compte'); await press('Explorer avec des données fictives');
      await press('Base aérienne 126 · Ventiseri-Solenzara'); await press('Ouvrir la base');
      await waitFor(()=>text('Accueil de démonstration'),'ouverture depuis le compte de test');
      await renderer.act(()=>tree.unmount());
      await renderer.act(async()=>{tree=renderer.create(React.createElement(mobile));});
      await waitFor(()=>text('Accueil de démonstration'),'retour direct à la dernière visite avec session présente');
      await renderer.act(async()=>visit.onClose());
      await waitFor(()=>text('Menu B'),'retour au compte connecté');
      legacyDirectory = true;
      await renderer.act(()=>tree.unmount());
      await renderer.act(async()=>{tree=renderer.create(React.createElement(mobile));});
      await waitFor(()=>button('Base aérienne 113 · Saint-Dizier'),'deux bases proposées avec l’ancien serveur');
      assert.ok(button('Base aérienne 126 · Ventiseri-Solenzara') && !button('Demander l’accès'));
      await press('Base aérienne 113 · Saint-Dizier'); await press('Ouvrir la base');
      assert.equal(visit.initialIndex,1);
      legacyDirectory = false;
      await renderer.act(async()=>visit.onClose());
      await waitFor(()=>text('Menu B'),'retour au service connecté');
      await press('Mon compte'); await press('Se déconnecter');
      await waitFor(()=>text('Connexion de recette'),'déconnexion locale');
      assert.equal(storage.get('mbc_sites_session_v1'),'unrelated-historical-session');
      assert.ok(!storage.has('mbc_preprod_strapi_v1'));
      await assert.rejects(call('/me','agent'),{status:401});
    }
    if (historical) {
      assert.ok(tokenReads>0);
      await press('Mon compte'); await press('Se déconnecter');
      assert.ok(loggedOut);
      await assert.rejects(call('/me','agent'),{status:401});
    }
    console.log(path.basename(appRoot)+' ('+(strategy||'oidc')+')'+': visite sans affectation, annuaire des référents par fonction, choix A/B sans code, cache hors ligne et lecture après retrait du rattachement vérifiés.');
  } finally {
    if(tree) await renderer.act(()=>tree.unmount());
    await db.close();
  }
}
run(...process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1;});
