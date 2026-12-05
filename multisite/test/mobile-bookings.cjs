// Exercise each fork's React components with that fork's React runtime and accessible button interactions.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const {JSDOM}=require('jsdom');

async function run(app) {
  const local=createRequire(path.resolve(app,'package.json'));
  const dom=new JSDOM('<main></main>',{url:'https://test.invalid'});
  global.window=dom.window;
  global.document=dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT=true;
  const React=local('react'), {act,createElement:h}=React, ts=local('typescript');
  const root=local('react-dom/client').createRoot(document.querySelector('main'));
  const action=({onPress,disabled,title,children})=>h('button',{onClick:onPress,disabled},title || children);
  const container=({children})=>h('div',null,children);
  const deps={
    react:React,'expo-crypto':{randomUUID:require('node:crypto').randomUUID},
    'react-native':{Platform:{OS:'ios'},TextInput:()=>h('input'),ActivityIndicator:()=>null,Text:container,View:container,Pressable:action,AppState:{addEventListener:()=>({remove(){}})}},
    '@react-native-community/datetimepicker':()=>null,
    '../context/ThemeContext':{useTheme:()=>({colors:{}})},'./SitePresentation':{siteStyles:()=>({}),SiteAction:action}
  };
  const components={};
  for(const name of ['SiteBookings','SiteEquipment']){
  const src=fs.readFileSync(path.resolve(app,'src/components/'+name+'.tsx'),'utf8');
  const compiled=ts.transpileModule(src,{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
  new Function('require','exports',compiled)(name=>{assert.ok(Object.hasOwn(deps,name),name);return deps[name];},components);
  }
  let submissions=[],done=0;
  const request=async(endpoint,token,body)=>{
    assert.equal(token,'visitor');
    if(endpoint==='/sites/b/booking-slots/2')return {day:'2099-12-03',today:'2099-12-03',timezone:'America/Guadeloupe',
      slots:[{starts:'2099-12-03T12:00:00Z',ends:'2099-12-03T12:30:00Z'}]};
    assert.equal(endpoint,'/sites/b/book/2');
    submissions.push(body);
    if(submissions.length===1)throw new TypeError('Connexion interrompue');
    return {id:123,status:'pending'};
  };
  const button=text=>[...document.querySelectorAll('button')].find(el=>el.textContent===text);
  try {
    await act(async()=>root.render(h(components.BookingSchedule,{request,site:'b',token:'visitor',room:{id:2,title:'Salle B'},close(){},complete(){done++;}})));
    assert.ok(button('Demander la réservation').disabled);
    await act(async()=>button('08:00 – 08:30').click());
    await act(async()=>button('Demander la réservation').click());
    assert.match(document.body.textContent,/Connexion interrompue/);
    await act(async()=>button('Demander la réservation').click());
    assert.deepEqual(submissions[0],submissions[1]);
    assert.ok(submissions[0].requestId && done===1);
    await act(async()=>root.render(h(components.MyBookings,{site:'b',token:'visitor',request:async endpoint=>{
      assert.equal(endpoint,'/sites/b/my-bookings');
      return {items:[{id:123,name:'Salle B',status:'rejected',reason:'Maintenance',starts:'2099-12-03T12:00:00Z',ends:'2099-12-03T12:30:00Z',timezone:'America/Guadeloupe'}]};
    }})));
    assert.match(document.body.textContent,/Refusée/);assert.match(document.body.textContent,/Maintenance/);
    let gift;
    await act(async()=>root.render(h(components.EquipmentForm,{site:'b',token:'visitor',item:{id:4,title:'Lampe',mode:'both',timezone:'Europe/Paris'},
      close(){},complete(){done++;},request:async(endpoint,token,body)=>{assert.equal(endpoint,'/sites/b/request-equipment/4');gift=body;}})));
    assert.match(document.body.textContent,/Période de prêt/);
    await act(async()=>button('Demander un don').click());
    assert.doesNotMatch(document.body.textContent,/Période de prêt/);
    await act(async()=>button('Demander le don').click());
    assert.equal(gift.type,'don');assert.ok(gift.requestId && done===2);assert.equal(gift.from,undefined);
    console.log(path.basename(app)+' · créneau local, rejeu après coupure et réponse du gestionnaire vérifiés.');
  } finally {await act(async()=>root.unmount());dom.window.close();}
}
run(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
