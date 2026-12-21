import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const theme=readFileSync(new URL('../theme-indigo.css',import.meta.url),'utf8');
const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const workspace=readFileSync(new URL('../workspace.js',import.meta.url),'utf8');

assert.match(html,/href="\.\/styles\.css"/);
assert.match(html,/href="\.\/theme-indigo\.css"/);
assert.ok(html.indexOf('href="./styles.css"')<html.indexOf('href="./theme-indigo.css"'),'El tema debe cargarse después del CSS base.');
assert.match(html,/id="mobile-menu-toggle"/);
assert.match(html,/aria-controls="main-navigation"/);
assert.match(html,/id="main-navigation"/);
assert.match(html,/id="student-area"/);
assert.match(html,/id="portal-area"/);
assert.match(html,/nav-link">Compartir oferta/);
console.log('OK: estructura, scripts, paneles y enlaces del tema.');

for(const bp of [1180,920,800,700,520,360]){
 assert.ok(theme.includes('max-width:'+bp+'px'),'Falta adaptar el ancho '+bp+'px');
}
for(const rule of ['--indigo-deep:#27235B','--purple:#7C3AED','.topbar.is-open .nav','.dashboard-sidebar.is-open + .dashboard-scrim','.offer-grid','.register-layout','.dashboard-metrics','.auth-shell']){
 assert.ok(theme.includes(rule),'Falta la regla '+rule);
}
console.log('OK: tokens índigo y ajustes responsive.');

assert.match(app,/mobileToggle\.setAttribute\('aria-expanded'/);
assert.match(app,/closeMobileNavigation\(\)/);
assert.match(app,/const canShareOffer =/);
assert.match(workspace,/data-dashboard-scrim/);
assert.match(workspace,/data-workspace-route/);
console.log('OK: navegación móvil, menú lateral y control visual por rol.');

const portal=readFileSync(new URL('../portal.js',import.meta.url),'utf8');
const brand=readFileSync(new URL('../assets/uc-logo.svg',import.meta.url),'utf8');
assert.match(html,/id="share-career-options"/);
assert.doesNotMatch(html,/<select id="share-careers"/);
assert.match(portal,/function careerCheckboxes\(/);
assert.match(portal,/chosenCareers\('share-careers'\)/);
assert.match(portal,/chosenCareers\('portal-carreras'\)/);
assert.match(portal,/request\('public-offer-submit',payload,true\)/);
assert.match(html,/src="\.\/assets\/uc-logo\.svg"/);
assert.match(html,/rel="icon" type="image\/svg\+xml" href="\.\/assets\/uc-logo\.svg"/);
assert.match(workspace,/src="\.\/assets\/uc-logo\.svg"/);
assert.match(brand,/data:image\/png;base64,/);
assert.match(theme,/\.career-option:has\(input:checked\)/);
console.log('OK: casillas de carrera, logo UC y envío externo.');

const student=readFileSync(new URL('../student.js',import.meta.url),'utf8');
const backend=readFileSync(new URL('../supabase/functions/bolsa-api/index.ts',import.meta.url),'utf8');
const feedback=readFileSync(new URL('../ux-feedback.js',import.meta.url),'utf8');
assert.match(html,/src="\.\/ux-feedback\.js"/);
assert.match(student,/item-actualmente_trabajo/);
assert.match(student,/prof-disponibilidad" required/);
assert.match(student,/window\.BolsaUI\.confirm/);
assert.match(portal,/data-applicant-profile/);
assert.match(portal,/company-applicant-profile/);
assert.match(backend,/if\(action==="company-applicant-profile"\)/);
assert.match(backend,/Completá habilidades y disponibilidad laboral/);
assert.match(backend,/Solo podés retirar postulaciones mientras la oferta esté vigente/);
assert.match(feedback,/window\.BolsaUI=\{notify,confirm:confirmAction,reason\}/);
assert.match(theme,/\.applicant-profile-details/);
console.log('OK: incidencias estudiantiles y perfil privado de postulantes cubiertos por pruebas de código.');



const api=readFileSync(new URL('../supabase/functions/bolsa-api/index.ts',import.meta.url),'utf8');
assert.match(api,/if\(action==="offers"\)\{\s*if\(!\(await canViewOffers\(req\)\)\)/);
assert.match(api,/if\(action==="offer-detail"\)\{\s*if\(!\(await canViewOffers\(req\)\)\)/);
assert.match(app,/if\(to==='ofertas' && !getToken\(\)\)/);
assert.match(app,/request\('offers',\{\},true\)/);
assert.match(html,/data-nav="ofertas" class="nav-link hidden"/);
assert.match(html,/id="hero-offers-cta" data-nav="login"/);
assert.match(portal,/request\('offer-detail',\{offer_id:Number\(edit\.dataset\.editOffer\)\},true\)/);
assert.match(student,/request\('offer-detail',\{offer_id:Number\(id\)\},true\)/);
console.log('OK: listado, detalle y navegación de ofertas protegidos para invitados.');

assert.match(app,/const canShareOffer = \(\) => !getToken\(\)/);
assert.match(html,/class="secondary-panel" id="company-share-panel"/);
assert.match(html,/data-nav="compartir" class="nav-link"/);
assert.match(html,/EMPRESAS SIN CUENTA/);
assert.match(html,/name="sitio_web"/);
assert.match(theme,/\.share-honeypot/);
assert.match(backend,/if\(action==="public-offer-submit"\)\{[\s\S]*?const claims=await sessionFrom\(req\);/);
assert.match(backend,/input\.sitio_web/);
console.log('OK: CU14 puede recibir propuestas externas sin sesión y las ofertas siguen privadas.');

assert.ok(portal.includes("if(location.hash.replace(/^#/,'').split('/')[0]==='compartir')populateShareCareers()"));
console.log('OK: el enlace directo a CU14 carga las carreras sin sesión.');

assert.match(portal,/id:'historial',label:'Historial de ofertas'/);
assert.match(portal,/function reviewList\(approved,historical=false\)/);
assert.match(portal,/window\.BolsaUI\.reason/);
assert.match(portal,/name="descripcion"/);
assert.match(backend,/if\(action==="offer-attachment"\)/);
assert.match(backend,/rpc\/actualizar_oferta_externa_aprobada/);
assert.match(backend,/pending,approved,history/);
assert.match(backend,/adjuntos:attachments/);
assert.match(student,/offer-flyer-section/);
assert.match(feedback,/function reason\(/);
assert.match(theme,/\.review-audit/);
assert.match(theme,/\.offer-flyer-image/);
console.log('OK: historial, flyer privado, edición transaccional y datos completos de empresa.');

assert.match(portal,/id:'reportes',label:'Reporte de ofertas'/);
assert.match(workspace,/reportes:'<rect/);
assert.match(theme,/\.report-table/);
assert.match(backend,/if\(action==="secretary-report"\)\{[\s\S]*?actorFor\(req,\["Secretaría Académica"\]\)/);
assert.match(backend,/reportAll\("postulacion"/);
assert.match(portal,/function downloadReportCsv\(/);
const start=portal.indexOf('function reportItems(){'),end=portal.indexOf('function company(){',start);
assert.ok(start>=0 && end>start,'Deben existir totalizadores de reporte.');
const testContext={
 reportData:{items:[
  {id_oferta:1,titulo:'Oferta de desarrollo',empresa:'Empresa A',estado:'Publicada',tipo:'Empleo',fecha:'2026-11-20',postulaciones:3},
  {id_oferta:2,titulo:'Oferta de pasantía',empresa:'Empresa B',estado:'Rechazada',tipo:'Pasantía',fecha:'2026-11-19',postulaciones:1}
 ]},
 reportFilters:{estado:'',tipo:''},
 E:v=>String(v??''),
 option:(id,name)=>'<option value="'+id+'">'+name+'</option>'
};
vm.createContext(testContext);
vm.runInContext(portal.slice(start,end)+'\n globalThis.testReport={reportHtml,reportItems};',testContext);
const full=testContext.testReport.reportHtml();
assert.match(full,/<strong>2<\/strong>/);
assert.match(full,/<strong>4<\/strong>/);
assert.match(full,/TOTAL GENERAL/);
assert.match(full,/Oferta de desarrollo/);
assert.match(full,/Oferta de pasantía/);
testContext.reportFilters.estado='Publicada';
const filtered=testContext.testReport.reportHtml();
assert.equal(testContext.testReport.reportItems().length,1);
assert.match(filtered,/<strong>1<\/strong>/);
assert.match(filtered,/<strong>3<\/strong>/);
assert.doesNotMatch(filtered,/Oferta de pasantía/);
testContext.reportFilters.estado='Vencida';
const empty=testContext.testReport.reportHtml();
assert.match(empty,/No se encontraron ofertas con estos filtros/);
assert.match(empty,/<strong>0<\/strong>/);
console.log('OK: reporte administrativo con acceso restringido, filtros y totalizadores coherentes.');


// Regresión: el catálogo excluye ofertas vencidas y conserva el último día de vigencia.
const expiryContext=vm.createContext({});
const expiryStart=app.indexOf('function isActiveCatalogOffer(');
const expiryEnd=app.indexOf('// Aplica los filtros visibles',expiryStart);
assert.ok(expiryStart>=0&&expiryEnd>expiryStart);
vm.runInContext(app.slice(expiryStart,expiryEnd),expiryContext);
for(const [estado,indefinida,fecha,esperado] of [
 ['Publicada',false,'2026-12-20',false],
 ['Publicada',false,'2026-12-21',true],
 ['Publicada',false,'2026-12-22',true],
 ['Publicada',true,null,true],
 ['Publicada',false,null,false],
 ['Vencida',false,'2026-12-20',false],
 ['Vencida',true,null,false],
 ['Pendiente de aprobación',false,'2026-12-22',false],
 ['Rechazada',true,null,false],
 ['Dada de baja',true,null,false]
]) assert.equal(expiryContext.isActiveCatalogOffer({estado,vigencia_indefinida:indefinida,fecha_vencimiento:fecha},'2026-12-21'),esperado);
const filterStart=api.indexOf('function activeOfferFilters(');
const filterEnd=api.indexOf('// Comprueba que existan',filterStart);
assert.ok(filterStart>=0&&filterEnd>filterStart);
vm.runInContext(api.slice(filterStart,filterEnd),expiryContext);
const activeFilter=expiryContext.activeOfferFilters('2026-12-21');
assert.equal(activeFilter.estado,'eq.Publicada');
assert.equal(activeFilter.or,'(vigencia_indefinida.eq.true,and(vigencia_indefinida.eq.false,fecha_vencimiento.gte.2026-12-21))');
for(const action of ['offers','offer-detail','offer-attachment']){
 const start=api.indexOf('if(action==="'+action+'"){');
 const end=api.indexOf('\n }',start);
 assert.ok(start>=0&&end>start);
 assert.ok(api.slice(start,end).includes('...activeOfferFilters()'),action+' debe filtrar vigencia en la consulta');
}
assert.ok(app.includes('state.offers.filter(o=>isActiveCatalogOffer(o))'));
assert.equal((student.match(/if\(!isActiveCatalogOffer\(o\)\)/g)||[]).length,2);
assert.ok(api.includes('estado:\'in.(Rechazada,"Dada de baja",Vencida)\''),'Conservar historial administrativo');
console.log('OK: vigencia del catálogo, detalles, adjuntos y conservación del historial.');
