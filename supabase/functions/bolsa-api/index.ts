/* =====================================================
   BACKEND: BOLSA LABORAL UNIVERSITARIA
   Supabase Edge Function: recibe las acciones del frontend,
   valida permisos y aplica reglas antes de consultar PostgreSQL.
   ===================================================== */
import nodemailer from "npm:nodemailer@10.6.1";
// Bolsa de Trabajo Universitaria · CU01/CU02 · versión académica
const BASE = Deno.env.get("SUPABASE_URL") || "";
const ADMIN_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization, apikey, x-client-info",
  "cache-control": "no-store"
};
// Registro académico simulado: todos los datos son ficticios.
// La validación del estudiante se realiza mediante el simulador
// académico privado en PostgreSQL, sin exponer cédulas en el código.
const studentMatriculaPattern = /^(?:[a-z][0-9]{5,7}|[0-9]{5,15})$/;
const normalizeMatricula = (value) => String(value ?? "").trim().toLowerCase();
const textEncoder = new TextEncoder();
function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });
}
function fail(message, status = 400) { return response({ ok: false, error: message }, status); }
function b64(bytes) {
  let bin = ""; for(const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function unb64(s) {
  const v = s.replace(/-/g,"+").replace(/_/g,"/");
  return Uint8Array.from(atob(v.padEnd(Math.ceil(v.length/4)*4,"=")), c => c.charCodeAt(0));
}
function equal(a,b) {
 if (a.length!==b.length) return false;
 let z=0;for(let i=0;i<a.length;i++)z |= a[i]^b[i];
 return z===0;
}
// Firma la sesión para impedir cambios no autorizados en el token.
async function hmac(data) {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode("bolsa-v1-session:"+ADMIN_KEY), {name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC",key,textEncoder.encode(data)));
}
// Crea el token de sesión firmado con fecha de vencimiento.
async function makeSession(user) {
 const claims = { id: user.id_usuario, tipo: user.tipo_usuario, exp: Math.floor(Date.now()/1000)+8*3600 };
 const encoded = b64(textEncoder.encode(JSON.stringify(claims)));
 return encoded+"."+b64(await hmac(encoded));
}
// Verifica firma y vigencia del token enviado por el navegador.
async function sessionFrom(req) {
 const header = req.headers.get("authorization") || "";
 const token = header.startsWith("Bearer ") ? header.slice(7):"";
 const [payload,sig,extra] = token.split(".");
 if (!payload || !sig || extra) return null;
 try {
  if (!equal(await hmac(payload),unb64(sig))) return null;
  const claims=JSON.parse(new TextDecoder().decode(unb64(payload)));
  if (!Number.isSafeInteger(claims.id) || claims.exp<=Math.floor(Date.now()/1000)) return null;
  return claims;
 } catch {return null;}
}
// Genera hashes PBKDF2 con sal aleatoria; no guarda contraseñas planas.
async function passHash(password) {
 const salt = crypto.getRandomValues(new Uint8Array(16));
 const key = await crypto.subtle.importKey("raw",textEncoder.encode(password),"PBKDF2",false,["deriveBits"]);
 const hash = new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:180000,hash:"SHA-256"},key,256));
 return "pbkdf2_sha256$180000$"+b64(salt)+"$"+b64(hash);
}
// Comprueba la contraseña ingresada contra el hash registrado.
async function matchPass(password, stored) {
 try {
  const [type,iterations,salt,expected] = stored.split("$");
  if(type!=="pbkdf2_sha256" || +iterations!==180000) return false;
  const key=await crypto.subtle.importKey("raw",textEncoder.encode(password),"PBKDF2",false,["deriveBits"]);
  const hash = new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",salt:unb64(salt),iterations:180000,hash:"SHA-256"},key,256));
  return equal(hash,unb64(expected));
 } catch { return false; }
}
/* =====================================================
   ACCESO A POSTGRESQL
   Función reutilizable para consultas REST con la clave de servicio
   guardada en los secretos del backend, nunca en JavaScript público.
   ===================================================== */
async function db(table, filters = {}, body = null, method="GET") {
 const url = new URL(BASE+"/rest/v1/"+table);
 for(const [k,v] of Object.entries(filters)) url.searchParams.set(k,String(v));
 const r=await fetch(url,{method,headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY,"content-type":"application/json","prefer":"return=representation"},body:body===null?undefined:JSON.stringify(body)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok) {
  console.error("Database operation failed:",table,r.status);
  throw new Error("No fue posible completar la operación con la base de datos.");
 }
 return data;
}
// Recupera los datos básicos del perfil según el rol.
async function userProfile(user) {
 const result={usuario:user.nombre_usuario, tipo:user.tipo_usuario};
 if(user.tipo_usuario==="Estudiante"){
  const arr=await db("estudiante",{select:"nombre,apellido,matricula,semestre_actual,id_carrera",id_usuario:"eq."+user.id_usuario,limit:1});
  if(arr.length) result.estudiante=arr[0];
 }
 return result;
}



// Envíos transaccionales vía Gmail SMTP/TLS. Claves exclusivamente en Edge Function Secrets.
/* =====================================================
   CORREO AUTOMÁTICO: GMAIL SMTP
   Utiliza secretos privados GMAIL_USER y GMAIL_APP_PASSWORD.
   Prepara notificaciones y enlaces de recuperación.
   ===================================================== */
function gmailConfigured(){
 const user=Deno.env.get("GMAIL_USER")||"";
 const password=(Deno.env.get("GMAIL_APP_PASSWORD")||"").replace(/\s+/g,"");
 return validEmail(user)&&password.length===16;
}
async function mail(to,subject,body){
 const user=(Deno.env.get("GMAIL_USER")||"").trim();
 const pass=(Deno.env.get("GMAIL_APP_PASSWORD")||"").replace(/\s+/g,"");
 if(!gmailConfigured()||!validEmail(to))return false;
 try{
  const transporter=nodemailer.createTransport({
   host:"smtp.gmail.com",port:465,secure:true,
   auth:{user,pass},
   connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000,
   pool:false
  });
  const info=await transporter.sendMail({
   from:{name:"Bolsa Laboral Universitaria",address:user},
   to,subject,text:body
  });
  return Array.isArray(info.accepted)&&info.accepted.some(a=>a.toLowerCase()===to.toLowerCase());
 }catch(e){
  // No registrar claves SMTP, tokens ni el contenido del mensaje.
  console.error("No se pudo enviar el correo con Gmail SMTP.");
  return false;
 }
}
async function sha256B64(raw){
 const result=new Uint8Array(await crypto.subtle.digest("SHA-256",textEncoder.encode(raw)));
 return b64(result);
}

// Valida rol, sesión y habilitación de empresas o revisores.
async function actorFor(req,acceptedRoles){
 const session=await sessionFrom(req);if(!session)return null;
 const found=await db("usuario",{select:"id_usuario,nombre_usuario,tipo_usuario,correo,habilitado",id_usuario:"eq."+session.id,limit:1});
 const user=found[0];if(!user||!user.habilitado||!acceptedRoles.includes(user.tipo_usuario))return null;
 if(user.tipo_usuario==="Empresa verificada"){
   const rows=await db("empresa_verificada",{select:"*",id_usuario:"eq."+user.id_usuario,habilitada:"eq.true",limit:1});
   if(!rows.length)return null;return {user,company:rows[0]};
 }
 const rows=await db("revisor",{select:"*",id_usuario:"eq."+user.id_usuario,habilitado:"eq.true",limit:1});
 if(!rows.length)return null;return {user,reviewer:rows[0]};
}
function careersInput(value){
 if(!Array.isArray(value))return [];
 return [...new Set(value.map(numberId).filter(Boolean))].slice(0,30);
}
function validEmail(value){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);}
function pyDate(){
 return new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Asuncion",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
}
// Una oferta del catálogo debe estar publicada y seguir vigente en Paraguay.
function activeOfferFilters(today=pyDate()){
 return {estado:"eq.Publicada",or:"(vigencia_indefinida.eq.true,and(vigencia_indefinida.eq.false,fecha_vencimiento.gte."+today+"))"};
}
// Comprueba que existan las carreras elegidas en la base de datos.
async function checkCareers(ids){
 if(!ids.length)throw new Error("Debés seleccionar al menos una carrera.");
 const rows=await db("carrera",{select:"id_carrera",id_carrera:"in.("+ids.join(",")+")"});
 if(rows.length!==ids.length)throw new Error("Se seleccionó una carrera inválida.");
}
async function setOfferCareers(offerId,careerIds){
 await db("oferta_carrera",{id_oferta:"eq."+offerId},null,"DELETE");
 if(careerIds.length)await db("oferta_carrera",{},careerIds.map(id_carrera=>({id_oferta:offerId,id_carrera})),"POST");
}
// Genera enlaces temporales de acceso a archivos privados.
async function signedAssetUrl(bucket,path,expires=180){
 const url=BASE+"/storage/v1/object/sign/"+bucket+"/"+path;
 const reply=await fetch(url,{method:"POST",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY,"content-type":"application/json"},body:JSON.stringify({expiresIn:expires})});
 const signed=await reply.json().catch(()=>({}));
 if(!reply.ok||!signed.signedURL)throw new Error("No se pudo abrir el adjunto.");
 const raw=String(signed.signedURL);
 return new URL(/^https?:\/\//.test(raw)?raw:"/storage/v1/"+raw.replace(/^\/?storage\/v1\//,"").replace(/^\//,""),BASE).href;
}

// Verifica que el usuario sea un estudiante registrado y habilitado.
async function studentForRequest(req) {
 const claims=await sessionFrom(req);
 if(!claims) return null;
 const users=await db("usuario",{select:"id_usuario,nombre_usuario,correo,contrasena_hash,tipo_usuario,habilitado",id_usuario:"eq."+claims.id,limit:1});
 const user=users[0];
 if(!user || !user.habilitado || user.tipo_usuario!=="Estudiante") return null;
 const students=await db("estudiante",{select:"*",id_usuario:"eq."+user.id_usuario,limit:1});
 if(!students.length)return null;
 return {user,student:students[0]};
}
// Sólo cuentas activas y con un perfil de rol vigente pueden consultar ofertas.
// Exige sesión habilitada para consultar el catálogo de ofertas.
async function canViewOffers(req){
 const claims=await sessionFrom(req);
 if(!claims)return false;
 const user=(await db("usuario",{select:"id_usuario,tipo_usuario,habilitado",id_usuario:"eq."+claims.id,limit:1}))[0];
 if(!user||!user.habilitado)return false;
 if(user.tipo_usuario==="Estudiante")
  return (await db("estudiante",{select:"id_estudiante",id_usuario:"eq."+user.id_usuario,limit:1})).length>0;
 if(user.tipo_usuario==="Empresa verificada")
  return (await db("empresa_verificada",{select:"id_empresa",id_usuario:"eq."+user.id_usuario,habilitada:"eq.true",limit:1})).length>0;
 if(["Centro de Estudiantes","Secretaría Académica"].includes(user.tipo_usuario))
  return (await db("revisor",{select:"id_revisor",id_usuario:"eq."+user.id_usuario,habilitado:"eq.true",instancia:"eq."+user.tipo_usuario,limit:1})).length>0;
 return false;
}
function safeField(v,len=250) {return String(v??"").trim().slice(0,len);}
function numberId(v) { const n=Number(v);return Number.isSafeInteger(n) && n>0?n:null; }
const itemTables={
 experiencia:{table:"experiencia_laboral",key:"id_experiencia",fields:["empresa","cargo","fecha_inicio","fecha_fin"]},
 idioma:{table:"idioma",key:"id_idioma",fields:["nombre","nivel"]},
 capacitacion:{table:"capacitacion",key:"id_capacitacion",fields:["tipo","nombre","institucion","anio"]}
};

/* =====================================================
   PUNTO DE ENTRADA DE LA API
   Lee la acción de la solicitud y la dirige al caso de uso.
   Las operaciones protegidas comprueban el usuario en el servidor.
   ===================================================== */
Deno.serve(async req => {
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(!BASE || !ADMIN_KEY) return fail("Configuración del servidor pendiente.",503);
 if(req.method==="GET") return response({ok:true,service:"Bolsa Laboral Universitaria",stage:"CU01-CU02"});
 if(req.method!=="POST")return fail("Método no permitido.",405);
 let input={};
 try{input=await req.json();}catch{return fail("JSON inválido.");}
 try{
 const action=String(input.action||"");
 // CATÁLOGO: devuelve carreras para formularios y filtros.
if(action==="careers"){
  const items=await db("carrera",{select:"id_carrera,nombre",order:"nombre.asc"});
  return response({ok:true,items});
 }
 // CU06: lista oportunidades disponibles para cuentas autorizadas.
if(action==="offers"){
  if(!(await canViewOffers(req)))return fail("Iniciá sesión con una cuenta habilitada para consultar las ofertas laborales.",401);
  const items=await db("oferta_laboral",{select:"id_oferta,titulo,tipo,descripcion,requisitos,estado,origen,fecha_publicacion,fecha_vencimiento,vigencia_indefinida",...activeOfferFilters(),order:"fecha_publicacion.desc",limit:50});
  if(items.length){
   const links=await db("oferta_carrera",{select:"id_oferta,id_carrera,carrera(nombre)",id_oferta:"in.("+items.map(o=>o.id_oferta).join(",")+")"});
   for(const item of items)item.carreras=links.filter(x=>x.id_oferta===item.id_oferta).map(x=>({id_carrera:x.id_carrera,nombre:x.carrera?.nombre||""}));
  }
  return response({ok:true,items});
 }
 // CU01 - REGISTRO: valida el padrón académico simulado y crea la cuenta.
if(action==="register"){
  const matricula=normalizeMatricula(input.matricula);
  const cedula=String(input.cedula||"").trim();
  const correo=String(input.correo||"").trim().toLowerCase();
  const password=String(input.password||"");
  const repeat=String(input.repeat||"");
  if(!studentMatriculaPattern.test(matricula)) return fail("Formato de matrícula inválido. Ejemplo: c06559.");
  if(!/^[0-9]{5,12}$/.test(cedula)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)||password.length<8||password.length>72||password!==repeat)
   return fail("Revisá matrícula, cédula, correo y contraseña (mínimo 8 caracteres).");
  // Antes de registrar la cuenta se verifica la matrícula en el simulador académico.
const academicRows = await db(
    "rpc/consultar_estudiante_academico_simulado",
    {},
    { p_matricula: matricula, p_cedula: cedula },
    "POST"
  );
  const academic=academicRows[0];
  if(!academic) return fail("La matrícula o la cédula no coinciden con el registro académico.");
  const dup=await db("usuario",{select:"id_usuario",or:"(nombre_usuario.eq."+matricula+",correo.eq."+correo+")",limit:1});
  if(dup.length) return fail("Ya existe una cuenta registrada con esa matrícula o correo.",409);
  const carreras=await db("carrera",{select:"id_carrera",nombre:"eq."+academic.carrera,limit:1});
  if(!carreras.length)return fail("La carrera académica no fue configurada.",503);
  const inserted=await db("usuario",{},[{nombre_usuario:matricula,correo,contrasena_hash:await passHash(password),tipo_usuario:"Estudiante",habilitado:true}], "POST");
  const u=inserted[0];
  try{
   await db("estudiante",{},[{id_usuario:u.id_usuario,id_carrera:carreras[0].id_carrera,matricula,cedula,nombre:academic.nombre,apellido:academic.apellido}],"POST");
  }catch(err){
   await db("usuario",{id_usuario:"eq."+u.id_usuario},null,"DELETE").catch(()=>{});
   throw err;
  }
  return response({ok:true,message:"Cuenta creada correctamente. Ya podés iniciar sesión."},201);
 }
 // CU02 - LOGIN: busca el usuario, compara la contraseña y emite la sesión.
if(action==="login"){
  const username=String(input.usuario||"").trim();
  const lookupUsername=/^[a-zA-Z][0-9]{5,7}$/.test(username) ? normalizeMatricula(username) : username;
  const password=String(input.password||"");
  if(!/^[a-zA-Z0-9._-]{3,80}$/.test(username)||!password)return fail("Usuario o contraseña incorrectos.",401);
  const users=await db("usuario",{select:"id_usuario,nombre_usuario,contrasena_hash,tipo_usuario,habilitado",nombre_usuario:"eq."+lookupUsername,limit:1});
  const u=users[0];
  if(!u || !(await matchPass(password,u.contrasena_hash))) return fail("Usuario o contraseña incorrectos.",401);
  if(!u.habilitado) return fail("Tu cuenta está deshabilitada. Contactá con Secretaría Académica.",403);
  return response({ok:true,token:await makeSession(u),profile:await userProfile(u)});
 }
 // SESIÓN: recupera el perfil actual de un token válido.
if(action==="me"){
  const claims=await sessionFrom(req);
  if(!claims)return fail("La sesión no es válida. Iniciá sesión de nuevo.",401);
  const users=await db("usuario",{select:"id_usuario,nombre_usuario,tipo_usuario,habilitado",id_usuario:"eq."+claims.id,limit:1});
  if(!users[0]||!users[0].habilitado)return fail("La cuenta no está habilitada.",403);
  return response({ok:true,profile:await userProfile(users[0])});
 }


 // CU07: recupera el detalle de una oferta con acceso privado.
if(action==="offer-detail"){
  if(!(await canViewOffers(req)))return fail("Iniciá sesión con una cuenta habilitada para consultar las ofertas laborales.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const offers=await db("oferta_laboral",{select:"*",id_oferta:"eq."+id,...activeOfferFilters(),limit:1});
  const offer=offers[0];if(!offer)return fail("Oferta no disponible.",404);
  const [careers,media,reviews,employers,senders,attachments]=await Promise.all([
   db("oferta_carrera",{select:"id_carrera,carrera(nombre)",id_oferta:"eq."+id}),
   db("medio_postulacion",{select:"tipo,valor",id_oferta:"eq."+id}),
   db("revision_oferta",{select:"decision,revisor(instancia)",id_oferta:"eq."+id,order:"fecha_revision.desc",limit:1}),
   offer.id_empresa?db("empresa_verificada",{select:"razon_social",id_empresa:"eq."+offer.id_empresa,limit:1}):Promise.resolve([]),
   offer.id_remitente?db("empresa_remitente",{select:"razon_social",id_remitente:"eq."+offer.id_remitente,limit:1}):Promise.resolve([]),
   offer.id_remitente?db("adjunto_oferta",{select:"id_adjunto,nombre_archivo,formato",id_oferta:"eq."+id}):Promise.resolve([])
  ]);
  return response({ok:true,offer:{
   id_oferta:offer.id_oferta,titulo:offer.titulo,tipo:offer.tipo,descripcion:offer.descripcion,requisitos:offer.requisitos,
   estado:offer.estado,origen:offer.origen,fecha_publicacion:offer.fecha_publicacion,
   fecha_vencimiento:offer.fecha_vencimiento,vigencia_indefinida:offer.vigencia_indefinida,
   verificada:Boolean(offer.id_empresa),empresa:employers[0]?.razon_social||senders[0]?.razon_social||"",
   carreras:careers.map(c=>({id_carrera:c.id_carrera,nombre:c.carrera?.nombre||""})),
   medios:media,adjuntos:attachments,aprobada_por:reviews[0]?.revisor?.instancia||""
  }});
 }



 // ADJUNTOS: entrega enlaces privados solo con permiso.
if(action==="offer-attachment"){
  // Un adjunto solo puede consultarse por usuario válido, y si la oferta está publicada y vigente.
  if(!(await canViewOffers(req)))return fail("Iniciá sesión para ver el adjunto de la oferta.",401);
  const id=numberId(input.attachment_id),offerId=numberId(input.offer_id);
  if(!id||!offerId)return fail("Adjunto inválido.");
  const [offer,attachment]=await Promise.all([
   db("oferta_laboral",{select:"id_oferta",id_oferta:"eq."+offerId,id_remitente:"not.is.null",...activeOfferFilters(),limit:1}),
   db("adjunto_oferta",{select:"id_oferta,ruta_archivo",id_adjunto:"eq."+id,limit:1})
  ]);
  if(!offer.length||!attachment.length||attachment[0].id_oferta!==offerId)return fail("Adjunto no disponible.",404);
  return response({ok:true,url:await signedAssetUrl("adjuntos-ofertas",attachment[0].ruta_archivo)});
 }

 // REPORTE: Secretaría consulta ofertas y postulaciones para totalizadores.
if(action==="secretary-report"){
  // Sólo Secretaría puede obtener este reporte administrativo. No modifica la BD.
  const actor=await actorFor(req,["Secretaría Académica"]);
  if(!actor)return fail("Acceso exclusivo de Secretaría Académica.",401);
  async function reportAll(table,select,order){
   const rows=[];
   for(let offset=0;offset<50000;offset+=500){
    const page=await db(table,{select,order,limit:500,offset});
    rows.push(...page);
    if(page.length<500)return rows;
   }
   throw new Error("El reporte superó el máximo permitido; consultá con el administrador.");
  }
  const [offers,applications,companies,senders]=await Promise.all([
   reportAll("oferta_laboral","id_oferta,id_empresa,id_remitente,titulo,tipo,estado,origen,fecha_envio,fecha_publicacion","id_oferta.desc"),
   reportAll("postulacion","id_postulacion,id_oferta","id_postulacion.asc"),
   reportAll("empresa_verificada","id_empresa,razon_social","id_empresa.asc"),
   reportAll("empresa_remitente","id_remitente,razon_social","id_remitente.asc")
  ]);
  const verified=new Map(companies.map(x=>[Number(x.id_empresa),x.razon_social]));
  const external=new Map(senders.map(x=>[Number(x.id_remitente),x.razon_social]));
  const counts=new Map();
  for(const p of applications)counts.set(Number(p.id_oferta),(counts.get(Number(p.id_oferta))||0)+1);
  const items=offers.map(o=>({
   id_oferta:o.id_oferta,titulo:o.titulo,tipo:o.tipo,estado:o.estado,
   origen:o.origen,
   empresa:o.id_empresa?verified.get(Number(o.id_empresa))||"Empresa verificada":external.get(Number(o.id_remitente))||"Empresa externa",
   fecha:o.fecha_publicacion||o.fecha_envio||null,
   postulaciones:counts.get(Number(o.id_oferta))||0
  }));
  return response({ok:true,items});
 }
 // CU21-CU22: Secretaría obtiene empresas y revisores.
if(action==="secretary-dashboard"){
  const actor=await actorFor(req,["Secretaría Académica"]);if(!actor)return fail("Acceso de Secretaría requerido.",401);
  const [companies,reviewers]=await Promise.all([
    db("empresa_verificada",{select:"id_empresa,id_usuario,ruc,razon_social,descripcion,persona_contacto,correo_contacto,telefono,habilitada",order:"id_empresa.desc"}),
    db("revisor",{select:"id_revisor,id_usuario,nombre,apellido,instancia,habilitado",order:"id_revisor.desc"})
  ]);
  const userIds=[...new Set([...companies,...reviewers].map(x=>x.id_usuario))];
  const users=userIds.length?await db("usuario",{select:"id_usuario,nombre_usuario,correo,habilitado",id_usuario:"in.("+userIds.join(",")+")"}):[];
  const mapped=new Map(users.map(x=>[x.id_usuario,x]));
  return response({ok:true,companies:companies.map(x=>({...x,usuario:mapped.get(x.id_usuario)||null})),reviewers:reviewers.map(x=>({...x,usuario:mapped.get(x.id_usuario)||null}))});
 }
 // CU21-CU22: creación de empresas verificadas o revisores.
if(action==="secretary-create-company"||action==="secretary-create-reviewer"){
  const actor=await actorFor(req,["Secretaría Académica"]);if(!actor)return fail("Acceso de Secretaría requerido.",401);
  const isCompany=action==="secretary-create-company";
  const username=safeField(input.usuario,80).toLowerCase(),
   email=safeField(input.correo,160).toLowerCase(),
   name=safeField(isCompany?input.razon_social:input.nombre,160),
   last=safeField(input.apellido,120),
   ruc=safeField(input.ruc,25),
   contact=safeField(input.persona_contacto,120),
   instance=safeField(input.instancia,60);
  if(!/^[a-z0-9._-]{3,80}$/.test(username)||!validEmail(email)||!name)return fail("Completá nombre, usuario y correo válido.");
  if(isCompany&&(!ruc||!contact))return fail("Completá el RUC y el contacto de la empresa.");
  if(!isCompany&&(!last||!["Centro de Estudiantes","Secretaría Académica"].includes(instance)))return fail("Completá apellido e instancia del revisor.");
  const duplicated=await db("usuario",{select:"id_usuario",or:"(nombre_usuario.eq."+username+",correo.eq."+email+")",limit:1});
  if(duplicated.length)return fail("Usuario o correo ya registrado.",409);
  const raw=crypto.getRandomValues(new Uint8Array(18));
  const temporary="BLU-"+b64(raw);
  const user=(await db("usuario",{},[{nombre_usuario:username,correo:email,contrasena_hash:await passHash(temporary),tipo_usuario:isCompany?"Empresa verificada":instance,habilitado:true}],"POST"))[0];
  try{
   if(isCompany)await db("empresa_verificada",{},[{id_usuario:user.id_usuario,ruc,razon_social:name,descripcion:safeField(input.descripcion,2000)||null,persona_contacto:contact,correo_contacto:email,telefono:safeField(input.telefono,30)||null,habilitada:true}],"POST");
   else await db("revisor",{},[{id_usuario:user.id_usuario,nombre:name,apellido:last,instancia:instance,habilitado:true}],"POST");
  }catch(e){
   await db("usuario",{id_usuario:"eq."+user.id_usuario},null,"DELETE").catch(()=>{});
   return fail("No se pudo crear la cuenta. Revisá los datos ingresados.",409);
  }
  const notified=await mail(email,"Acceso a Bolsa Laboral Universitaria","Usuario: "+username+"\nContraseña temporal: "+temporary+"\nPor seguridad, cambiá esta contraseña al ingresar.");
  return response({ok:true,message:notified?"Cuenta creada. Se enviaron las credenciales por correo.":"Cuenta creada, pero no se enviaron las credenciales por correo. Copiá la contraseña temporal ahora.",temporary_password:notified?null:temporary,username});
 }
 // CU21-CU22: actualización de empresas o revisores.
if(action==="secretary-company-update"||action==="secretary-reviewer-update"){
  const actor=await actorFor(req,["Secretaría Académica"]);if(!actor)return fail("Acceso de Secretaría requerido.",401);
  const isCompany=action==="secretary-company-update";
  const id=numberId(input.id),enabled=Boolean(input.habilitado);
  if(!id)return fail("Identificador inválido.");
  const table=isCompany?"empresa_verificada":"revisor";
  const key=isCompany?"id_empresa":"id_revisor";
  const found=await db(table,{select:"id_usuario", [key]:"eq."+id,limit:1});
  if(!found.length)return fail("Registro no encontrado.",404);
  if(found[0].id_usuario===actor.user.id_usuario&&!enabled)return fail("No podés deshabilitar tu propio usuario.",409);
  const data=isCompany?
   {razon_social:safeField(input.razon_social,160),descripcion:safeField(input.descripcion,2000)||null,persona_contacto:safeField(input.persona_contacto,120),correo_contacto:safeField(input.correo_contacto,160).toLowerCase(),telefono:safeField(input.telefono,30)||null,habilitada:enabled}:
   {nombre:safeField(input.nombre,100),apellido:safeField(input.apellido,100),instancia:safeField(input.instancia,60),habilitado:enabled};
  if(isCompany&&(!data.razon_social||!data.persona_contacto||!validEmail(data.correo_contacto)))return fail("Completá los datos de la empresa.");
  if(!isCompany&&(!data.nombre||!data.apellido||!["Centro de Estudiantes","Secretaría Académica"].includes(data.instancia)))return fail("Datos de revisor inválidos.");
  await db(table,{[key]:"eq."+id},data,"PATCH");
  await db("usuario",{id_usuario:"eq."+found[0].id_usuario},{habilitado:enabled,...(!isCompany?{tipo_usuario:data.instancia}:{})},"PATCH");
  return response({ok:true,message:"Registro actualizado."});
 }

 // PANEL EMPRESA: recupera sus ofertas y datos.
if(action==="company-dashboard"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const offers=await db("oferta_laboral",{select:"id_oferta,titulo,tipo,estado,fecha_publicacion,fecha_vencimiento,vigencia_indefinida,descripcion,requisitos",id_empresa:"eq."+actor.company.id_empresa,order:"id_oferta.desc"});
  return response({ok:true,company:actor.company,offers});
 }
 // CU24: modifica el perfil de la empresa autenticada.
if(action==="company-profile-save"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const name=safeField(input.razon_social,150),description=safeField(input.descripcion,1500),
        contact=safeField(input.persona_contacto,120),email=safeField(input.correo_contacto,160).toLowerCase(),
        phone=safeField(input.telefono,30);
  if(!name||!contact||!validEmail(email)||(phone&&!/^[+0-9 ()-]{5,30}$/.test(phone)))return fail("Revisá la razón social y los datos de contacto.");
  await db("empresa_verificada",{id_empresa:"eq."+actor.company.id_empresa},{razon_social:name,descripcion:description||null,persona_contacto:contact,correo_contacto:email,telefono:phone||null},"PATCH");
  return response({ok:true,message:"Perfil de la empresa actualizado."});
 }
 // CU10-CU11: publica o modifica ofertas de empresa verificada.
if(action==="company-offer-save"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const ids=careersInput(input.carreras),id=numberId(input.offer_id);
  const title=safeField(input.titulo,180),kind=safeField(input.tipo,20),description=safeField(input.descripcion,4000),requirements=safeField(input.requisitos,4000);
  const indefinite=Boolean(input.vigencia_indefinida),end=safeField(input.fecha_vencimiento,10);
  if(!title||!["Empleo","Pasantía"].includes(kind)||!description||!requirements||(!indefinite&&(!/^\d{4}-\d{2}-\d{2}$/.test(end)||end<=pyDate())))return fail("Completá título, tipo, descripción, requisitos y una vigencia futura.");
  await checkCareers(ids);
  const offerData={titulo:title,tipo:kind,descripcion:description,requisitos:requirements,vigencia_indefinida:indefinite,fecha_vencimiento:indefinite?null:end};
  let offerId;
  if(id){
   const current=await db("oferta_laboral",{select:"id_oferta",id_oferta:"eq."+id,id_empresa:"eq."+actor.company.id_empresa,estado:"eq.Publicada",limit:1});
   if(!current.length)return fail("No podés editar esa oferta.",409);
   await db("oferta_laboral",{id_oferta:"eq."+id,id_empresa:"eq."+actor.company.id_empresa,estado:"eq.Publicada"},offerData,"PATCH");offerId=id;
  }else{
   const made=await db("oferta_laboral",{},[{id_empresa:actor.company.id_empresa,...offerData,origen:"Empresa verificada",estado:"Publicada",fecha_publicacion:new Date().toISOString()}],"POST");
   offerId=made[0].id_oferta;
  }
  await setOfferCareers(offerId,ids);
  return response({ok:true,message:id?"Oferta actualizada.":"Oferta publicada.",offer_id:offerId});
 }
 // CU12: da de baja una oferta y cierra las postulaciones.
if(action==="company-offer-drop"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const changed=await db("oferta_laboral",{id_oferta:"eq."+id,id_empresa:"eq."+actor.company.id_empresa,estado:"eq.Publicada"},{estado:"Dada de baja",fecha_baja:new Date().toISOString()},"PATCH");
  if(!changed.length)return fail("La oferta ya no está publicada o no te pertenece.",409);
  await db("postulacion",{id_oferta:"eq."+id,estado:"eq.Activa"},{estado:"Cerrada"},"PATCH");
  return response({ok:true,message:"Oferta dada de baja y postulaciones cerradas."});
 }
 // CU13: lista los postulantes de una oferta de la empresa.
if(action==="company-applicants"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const own=await db("oferta_laboral",{select:"id_oferta,titulo",id_oferta:"eq."+id,id_empresa:"eq."+actor.company.id_empresa,limit:1});
  if(!own.length)return fail("La oferta no te pertenece.",403);
  const apps=await db("postulacion",{select:"id_postulacion,id_estudiante,estado,fecha_postulacion",id_oferta:"eq."+id,order:"fecha_postulacion.desc"});
  const people=[];
  for(const a of apps){
   const student=(await db("estudiante",{select:"nombre,apellido,matricula",id_estudiante:"eq."+a.id_estudiante,limit:1}))[0];
   const cv=(await db("curriculum_vitae",{select:"nombre_archivo",id_estudiante:"eq."+a.id_estudiante,limit:1}))[0];
   const prof=(await db("perfil_profesional",{select:"habilidades,tecnologias,disponibilidad_laboral",id_estudiante:"eq."+a.id_estudiante,limit:1}))[0];
   people.push({id_postulacion:a.id_postulacion,id_estudiante:a.id_estudiante,estado:a.estado,fecha_postulacion:a.fecha_postulacion,nombre:student?.nombre||"",apellido:student?.apellido||"",matricula:student?.matricula||"",cv:cv?.nombre_archivo||null,perfil:prof||null});
  }
  return response({ok:true,title:own[0].titulo,applicants:people});
 }
 // CU13: muestra el perfil autorizado de un postulante.
if(action==="company-applicant-profile"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const applicationId=numberId(input.application_id);if(!applicationId)return fail("Postulación inválida.");
  const application=(await db("postulacion",{select:"id_estudiante,id_oferta,estado,fecha_postulacion",id_postulacion:"eq."+applicationId,limit:1}))[0];
  if(!application)return fail("La postulación no existe.",404);
  const own=await db("oferta_laboral",{select:"id_oferta,titulo",id_oferta:"eq."+application.id_oferta,id_empresa:"eq."+actor.company.id_empresa,limit:1});
  if(!own.length)return fail("No tenés permiso para consultar este perfil.",403);
  const student=(await db("estudiante",{select:"nombre,apellido,matricula,id_carrera,semestre_actual",id_estudiante:"eq."+application.id_estudiante,limit:1}))[0];
  if(!student)return fail("No se encontró el estudiante.",404);
  const [career,professional,cv]=await Promise.all([
   db("carrera",{select:"nombre",id_carrera:"eq."+student.id_carrera,limit:1}),
   db("perfil_profesional",{select:"id_perfil,habilidades,tecnologias,disponibilidad_laboral",id_estudiante:"eq."+application.id_estudiante,limit:1}),
   db("curriculum_vitae",{select:"nombre_archivo,fecha_carga",id_estudiante:"eq."+application.id_estudiante,limit:1})
  ]);
  let experiences=[],languages=[],trainings=[];
  if(professional[0]){
   const id=professional[0].id_perfil;
   [experiences,languages,trainings]=await Promise.all([
    db("experiencia_laboral",{select:"empresa,cargo,fecha_inicio,fecha_fin",id_perfil:"eq."+id,order:"fecha_inicio.desc"}),
    db("idioma",{select:"nombre,nivel",id_perfil:"eq."+id}),
    db("capacitacion",{select:"tipo,nombre,institucion,anio",id_perfil:"eq."+id})
   ]);
  }
  return response({ok:true,application_id:applicationId,offer_title:own[0].titulo,
   student:{nombre:student.nombre,apellido:student.apellido,matricula:student.matricula,carrera:career[0]?.nombre||"",semestre_actual:student.semestre_actual},
   professional:professional[0]?{habilidades:professional[0].habilidades,tecnologias:professional[0].tecnologias,disponibilidad_laboral:professional[0].disponibilidad_laboral}:null,
   experiences,languages,trainings,cv:cv[0]?.nombre_archivo||null});
 }
 // CU13: permite consultar un CV mediante un enlace temporal.
if(action==="company-applicant-cv"){
  const actor=await actorFor(req,["Empresa verificada"]);if(!actor)return fail("Acceso de empresa requerido.",401);
  const id=numberId(input.application_id);if(!id)return fail("Postulación inválida.");
  const arr=await db("postulacion",{select:"id_estudiante,id_oferta",id_postulacion:"eq."+id,limit:1});
  if(!arr.length)return fail("Postulación inexistente.",404);
  const own=await db("oferta_laboral",{select:"id_oferta",id_oferta:"eq."+arr[0].id_oferta,id_empresa:"eq."+actor.company.id_empresa,limit:1});
  if(!own.length)return fail("No tenés acceso a esta postulación.",403);
  const cv=(await db("curriculum_vitae",{select:"ruta_archivo",id_estudiante:"eq."+arr[0].id_estudiante,limit:1}))[0];
  if(!cv)return fail("Este estudiante no tiene CV.",404);
  return response({ok:true,url:await signedAssetUrl("cv-estudiantes",cv.ruta_archivo)});
 }
 // CU14: registra propuestas externas pendientes de aprobación.
if(action==="public-offer-submit"){
  // CU14: empresas sin usuario pueden remitir propuestas SIN consultar las ofertas.
  // Si alguien ya tiene una sesión activa, debe usar un rol habilitado.
  const claims=await sessionFrom(req);
  if(claims && !(await actorFor(req,["Empresa verificada","Secretaría Académica"])))
   return fail("Usá una cuenta de empresa autorizada o enviá la propuesta como empresa externa sin iniciar sesión.",403);
  // Campo trampa no visible para personas; rechazar envíos automatizados básicos.
  if(String(input.sitio_web||"").trim())return fail("No se pudo procesar la solicitud.",400);
  const company=safeField(input.razon_social,160),contact=safeField(input.persona_contacto,120),
    contactMail=safeField(input.correo_contacto,160).toLowerCase(),phone=safeField(input.telefono_contacto,30),
    title=safeField(input.titulo,180),description=safeField(input.descripcion,4000),
    requirements=safeField(input.requisitos,4000),kind=safeField(input.tipo,30),
    mediumType=safeField(input.medio_tipo,20),mediumValue=safeField(input.medio_valor,350);
  const ids=careersInput(input.carreras);
  if(!company||!contact||!validEmail(contactMail)||!title||!description||!requirements||!["Empleo","Pasantía"].includes(kind)||!ids.length)return fail("Completá los datos obligatorios de la empresa y la oferta.");
  if(phone&&!/^[+0-9 ()-]{5,30}$/.test(phone))return fail("Teléfono inválido.");
  if(!((mediumType==="Correo"&&validEmail(mediumValue))||(mediumType==="Enlace"&&/^https:\/\/[^\s]+$/i.test(mediumValue))))return fail("Ingresá un correo o un enlace HTTPS válido para postularse.");
  await checkCareers(ids);
  const made=(await db("empresa_remitente",{},[{razon_social:company,persona_contacto:contact,correo_contacto:contactMail,telefono_contacto:phone||null}],"POST"))[0];
  let offer;
  try{
   offer=(await db("oferta_laboral",{},[{id_remitente:made.id_remitente,titulo:title,tipo:kind,descripcion:description,requisitos:requirements,origen:"Empresa no verificada",estado:"Pendiente de aprobación",fecha_envio:new Date().toISOString(),vigencia_indefinida:false}],"POST"))[0];
   await db("medio_postulacion",{},[{id_oferta:offer.id_oferta,tipo:mediumType,valor:mediumValue}],"POST");
   await setOfferCareers(offer.id_oferta,ids);
   const attached=String(input.file_base64||"");
   if(attached){
     const filename=safeField(input.filename,200);
     if(attached.length>7000000||!/\.(pdf|png|jpe?g)$/i.test(filename))throw new Error("El adjunto debe ser PDF, PNG o JPEG de hasta 5 MB.");
     let bytes;try{bytes=Uint8Array.from(atob(attached),c=>c.charCodeAt(0));}catch{throw new Error("Adjunto inválido.");}
     if(bytes.length>5242880)throw new Error("El adjunto supera los 5 MB.");
     const kindFile=/\.pdf$/i.test(filename)?"application/pdf":/\.png$/i.test(filename)?"image/png":"image/jpeg";
     const magic=kindFile==="application/pdf"?(bytes[0]===37&&bytes[1]===80&&bytes[2]===68&&bytes[3]===70):kindFile==="image/png"?(bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71):(bytes[0]===255&&bytes[1]===216);
     if(!magic)throw new Error("El formato del adjunto no es válido.");
     const ext=kindFile==="application/pdf"?"pdf":kindFile==="image/png"?"png":"jpg";
     const path=offer.id_oferta+"/"+crypto.randomUUID()+"."+ext;
     const uploaded=await fetch(BASE+"/storage/v1/object/adjuntos-ofertas/"+path,{method:"POST",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY,"content-type":kindFile},body:bytes});
     if(!uploaded.ok)throw new Error("No se pudo guardar el adjunto.");
     await db("adjunto_oferta",{},[{id_oferta:offer.id_oferta,nombre_archivo:filename,formato:kindFile,tamano_bytes:bytes.length,ruta_archivo:path}],"POST");
   }
  }catch(err){
   if(offer){
     await db("adjunto_oferta",{id_oferta:"eq."+offer.id_oferta},null,"DELETE").catch(()=>{});
     await db("oferta_carrera",{id_oferta:"eq."+offer.id_oferta},null,"DELETE").catch(()=>{});
     await db("medio_postulacion",{id_oferta:"eq."+offer.id_oferta},null,"DELETE").catch(()=>{});
     await db("oferta_laboral",{id_oferta:"eq."+offer.id_oferta},null,"DELETE").catch(()=>{});
   }
   await db("empresa_remitente",{id_remitente:"eq."+made.id_remitente},null,"DELETE").catch(()=>{});
   return fail(err.message?.startsWith("El adjunto")||err.message?.startsWith("No se pudo")?err.message:"No se pudo enviar la oferta.",400);
  }
  return response({ok:true,message:"Oferta recibida. Será revisada y, si se aprueba, estará vigente 14 días."},201);
 }
 // CU15: consulta ofertas pendientes, aprobadas e historial.
if(action==="reviewer-dashboard"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const [pending,approved,history]=await Promise.all([
   db("oferta_laboral",{select:"id_oferta,id_remitente,titulo,tipo,descripcion,requisitos,fecha_envio,estado",estado:"eq.Pendiente de aprobación",id_remitente:"not.is.null",order:"fecha_envio.asc"}),
   db("oferta_laboral",{select:"id_oferta,id_remitente,titulo,tipo,descripcion,requisitos,fecha_vencimiento,estado",estado:"eq.Publicada",id_remitente:"not.is.null",order:"id_oferta.desc"}),
   db("oferta_laboral",{select:"id_oferta,id_remitente,titulo,tipo,fecha_baja,fecha_vencimiento,estado",estado:'in.(Rechazada,"Dada de baja",Vencida)',id_remitente:"not.is.null",order:"id_oferta.desc"})
  ]);
  const all=[...pending,...approved,...history];
  const remitentes=all.length?await db("empresa_remitente",{select:"*",id_remitente:"in.("+[...new Set(all.map(x=>x.id_remitente))].join(",")+")"}):[];
  const applicantsMap=new Map(remitentes.map(e=>[e.id_remitente,e]));
  for(const o of all)o.empresa=applicantsMap.get(o.id_remitente)||null;
  return response({ok:true,reviewer:actor.reviewer,pending,approved,history});
 }
 // CU15: consulta los datos y antecedentes de revisión.
if(action==="reviewer-offer-detail"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const arr=await db("oferta_laboral",{select:"*",id_oferta:"eq."+id,id_remitente:"not.is.null",limit:1});
  if(!arr.length)return fail("Oferta inexistente.",404);
  const o=arr[0];
  const [sender,media,careers,attachments,revisions]=await Promise.all([
   db("empresa_remitente",{select:"*",id_remitente:"eq."+o.id_remitente,limit:1}),
   db("medio_postulacion",{select:"tipo,valor",id_oferta:"eq."+id}),
   db("oferta_carrera",{select:"id_carrera,carrera(nombre)",id_oferta:"eq."+id}),
   db("adjunto_oferta",{select:"id_adjunto,nombre_archivo,ruta_archivo,formato",id_oferta:"eq."+id}),
   db("revision_oferta",{select:"decision,motivo_rechazo,fecha_revision,revisor(instancia)",id_oferta:"eq."+id,order:"fecha_revision.desc"})
  ]);
  return response({ok:true,offer:o,sender:sender[0]||null,media,careers,revisions,attachments:attachments.map(({ruta_archivo,...rest})=>rest)});
 }
 // CU15: consulta adjuntos con permisos de revisor.
if(action==="reviewer-attachment"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const id=numberId(input.attachment_id);if(!id)return fail("Adjunto inválido.");
  const found=await db("adjunto_oferta",{select:"ruta_archivo",id_adjunto:"eq."+id,limit:1});
  if(!found.length)return fail("Adjunto inexistente.",404);
  return response({ok:true,url:await signedAssetUrl("adjuntos-ofertas",found[0].ruta_archivo)});
 }
 // CU16: valida aprobación/rechazo y exige motivo al rechazar.
if(action==="reviewer-evaluate"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const id=numberId(input.offer_id),decision=safeField(input.decision,30),reason=safeField(input.motivo,1500);
  if(!id||!["Aprobar","Rechazar"].includes(decision)||(decision==="Rechazar"&&!reason))return fail("Faltan datos de evaluación.");
  const offers=await db("oferta_laboral",{select:"id_oferta",id_oferta:"eq."+id,estado:"eq.Pendiente de aprobación",id_remitente:"not.is.null",limit:1});
  if(!offers.length)return fail("Esta oferta ya fue evaluada.",409);
  // CU16: operación transaccional para guardar decisión, vencimiento y revisión juntos.
  // RPC transaccional: cambia el estado y registra la decisión conjuntamente.
const done=await db("rpc/evaluar_oferta_pendiente",{},{
   p_id_oferta:id,p_id_revisor:actor.reviewer.id_revisor,
   p_decision:decision,p_motivo:decision==="Rechazar"?reason:null
  },"POST");
  if(!done.length)return fail("Esta oferta ya fue evaluada.",409);
  if(decision==="Rechazar"){
   const offerDetail=await db("oferta_laboral",{select:"id_remitente",id_oferta:"eq."+id,limit:1});
   const receiver=offerDetail[0]?await db("empresa_remitente",{select:"correo_contacto",id_remitente:"eq."+offerDetail[0].id_remitente,limit:1}):[];
   const notified=receiver[0]?await mail(receiver[0].correo_contacto,"Revisión de oferta laboral","Tu oferta fue rechazada por "+actor.reviewer.instancia+". Motivo: "+reason):false;
   return response({ok:true,message:notified?"Oferta rechazada y correo enviado.":"Oferta rechazada. No se pudo enviar el correo de notificación."});
  }
  return response({ok:true,message:"Oferta aprobada y publicada por 14 días."});
 }
 // CU23: modifica una oferta aprobada sin ampliar su vencimiento.
if(action==="reviewer-approved-save"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const id=numberId(input.offer_id),ids=careersInput(input.carreras),
   title=safeField(input.titulo,180),description=safeField(input.descripcion,4000),requirements=safeField(input.requisitos,4000),
   mediaType=safeField(input.medio_tipo,20),mediaValue=safeField(input.medio_valor,350);
  if(!id||!title||!description||!requirements||!ids.length||!((mediaType==="Correo"&&validEmail(mediaValue))||(mediaType==="Enlace"&&/^https:\/\/[^\s]+$/i.test(mediaValue))))
   return fail("Completá título, descripción, requisitos, carreras y un correo o enlace HTTPS válido.");
  await checkCareers(ids);
  // CU23: un error revierte toda la edición; preserva la fecha de vencimiento.
  const updated=await db("rpc/actualizar_oferta_externa_aprobada",{},{
   p_id_oferta:id,p_titulo:title,p_descripcion:description,p_requisitos:requirements,
   p_carreras:ids,p_medio_tipo:mediaType,p_medio_valor:mediaValue
  },"POST");
  if(!updated.length)return fail("Esta oferta ya no está publicada y no puede modificarse.",409);
  return response({ok:true,message:"Oferta actualizada correctamente. Se conservó su fecha de vencimiento."});
 }
 // CU23: da de baja una oferta externa aprobada.
if(action==="reviewer-approved-drop"){
  const actor=await actorFor(req,["Centro de Estudiantes","Secretaría Académica"]);if(!actor)return fail("Acceso de revisor requerido.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const changed=await db("oferta_laboral",{id_oferta:"eq."+id,id_remitente:"not.is.null",estado:"eq.Publicada"},{estado:"Dada de baja",fecha_baja:new Date().toISOString(),id_revisor_baja:actor.reviewer.id_revisor},"PATCH");
  if(!changed.length)return fail("La oferta ya no está publicada.",409);
  return response({ok:true,message:"Oferta dada de baja."});
 }

 // PANEL ESTUDIANTE: carga información académica y profesional.
if(action==="student-dashboard"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const {user,student}=auth;
  const [carreras,profesionales,curriculums]=await Promise.all([
   db("carrera",{select:"id_carrera,nombre",order:"nombre.asc"}),
   db("perfil_profesional",{select:"*",id_estudiante:"eq."+student.id_estudiante,limit:1}),
   db("curriculum_vitae",{select:"id_cv,nombre_archivo,fecha_carga,tamano_bytes",id_estudiante:"eq."+student.id_estudiante,limit:1})
  ]);
  const prof=profesionales[0]||null;
  let experiencias=[],idiomas=[],capacitaciones=[];
  if(prof){
    [experiencias,idiomas,capacitaciones]=await Promise.all([
     db("experiencia_laboral",{select:"*",id_perfil:"eq."+prof.id_perfil,order:"id_experiencia.desc"}),
     db("idioma",{select:"*",id_perfil:"eq."+prof.id_perfil,order:"id_idioma.desc"}),
     db("capacitacion",{select:"*",id_perfil:"eq."+prof.id_perfil,order:"id_capacitacion.desc"})
    ]);
  }
  const {cedula,fecha_nacimiento,telefono,semestre_actual,matricula,nombre,apellido,id_carrera}=student;
  return response({ok:true,student:{matricula,cedula,nombre,apellido,fecha_nacimiento,telefono,semestre_actual,id_carrera,correo:user.correo},carreras,professional:prof,experiencias,idiomas,capacitaciones,cv:curriculums[0]||null});
 }
 // CU03: actualiza datos académicos de forma transaccional.
if(action==="student-academic-save"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const correo=safeField(input.correo,160).toLowerCase();
  const telefono=safeField(input.telefono,25);
  const fecha=safeField(input.fecha_nacimiento,10);
  const semestre=input.semestre_actual==null || String(input.semestre_actual).trim()===""?null:Number(input.semestre_actual);
  const carrera=numberId(input.id_carrera);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)|| (telefono&&!/^[+0-9 ()-]{5,25}$/.test(telefono))||(fecha&&!/^\d{4}-\d{2}-\d{2}$/.test(fecha))||(fecha&&isNaN(Date.parse(fecha)))||(fecha&&fecha>new Date().toISOString().slice(0,10))||(semestre!==null&&(!Number.isInteger(semestre)||semestre<1||semestre>20))||!carrera) return fail("Revisá el correo, teléfono, fecha, semestre y carrera.");
  const careers=await db("carrera",{select:"id_carrera",id_carrera:"eq."+carrera,limit:1});
  if(!careers.length)return fail("La carrera no existe.");
  const others=await db("usuario",{select:"id_usuario",correo:"eq."+correo,limit:1});
  if(others.length&&others[0].id_usuario!==auth.user.id_usuario)return fail("El correo ya está registrado.",409);
  // CU03: actualización atómica; ningún dato cambia si falla otro.
  const saved=await db("rpc/guardar_perfil_academico",{},{
   p_id_usuario:auth.user.id_usuario,p_id_estudiante:auth.student.id_estudiante,
   p_correo:correo,p_telefono:telefono||null,p_fecha_nacimiento:fecha||null,
   p_semestre:semestre,p_id_carrera:carrera
  },"POST");
  if(!saved.length)return fail("No se pudo actualizar el perfil académico.",409);
  return response({ok:true,message:"Perfil académico actualizado."});
 }
 // CU04: guarda habilidades y disponibilidad laboral.
if(action==="student-professional-save"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const data={habilidades:safeField(input.habilidades,1500)||null,tecnologias:safeField(input.tecnologias,1500)||null,disponibilidad_laboral:safeField(input.disponibilidad_laboral,100)||null};
  if(!data.habilidades||!data.disponibilidad_laboral)return fail("Completá habilidades y disponibilidad laboral antes de guardar.");
  const found=await db("perfil_profesional",{select:"id_perfil",id_estudiante:"eq."+auth.student.id_estudiante,limit:1});
  if(found.length)await db("perfil_profesional",{id_perfil:"eq."+found[0].id_perfil},data,"PATCH");
  else await db("perfil_profesional",{},[{id_estudiante:auth.student.id_estudiante,...data}],"POST");
  return response({ok:true,message:"Perfil profesional guardado."});
 }
 // CU04: mantiene experiencia, idioma y capacitaciones.
if(action==="student-item-save"||action==="student-item-remove"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const item=itemTables[String(input.item_type||"")];
  if(!item)return fail("Tipo de dato inválido.");
  let prof=(await db("perfil_profesional",{select:"id_perfil",id_estudiante:"eq."+auth.student.id_estudiante,limit:1}))[0];
  if(!prof){
   if(action==="student-item-remove")return fail("El elemento no existe.",404);
   prof=(await db("perfil_profesional",{},[{id_estudiante:auth.student.id_estudiante}],"POST"))[0];
  }
  const id=numberId(input.item_id);
  if(action==="student-item-remove"){
   if(!id)return fail("Identificador inválido.");
   const found=await db(item.table,{select:item.key,[item.key]:"eq."+id,id_perfil:"eq."+prof.id_perfil,limit:1});
   if(!found.length)return fail("No existe ese registro en tu perfil.",404);
   await db(item.table,{[item.key]:"eq."+id,id_perfil:"eq."+prof.id_perfil},null,"DELETE");
   return response({ok:true,message:"Registro eliminado."});
  }
  const data={};
  const maxByTable={
   experiencia_laboral:{empresa:140,cargo:120,fecha_inicio:10,fecha_fin:10},
   idioma:{nombre:80,nivel:60},
   capacitacion:{tipo:30,nombre:180,institucion:140}
  };
  for(const field of item.fields){
   if(field==="anio"){data[field]=input.anio?Number(input.anio):null;continue;}
   const raw=String(input[field]??"").trim();
   const max=maxByTable[item.table][field];
   if(raw.length>max)return fail("El campo "+field+" supera los "+max+" caracteres permitidos.");
   data[field]=raw||null;
  }
  if(item===itemTables.experiencia){
   if(!data.empresa||!data.cargo)return fail("Ingresá la empresa y el cargo.");
   const ongoing=input.actualmente_trabajo===true||input.actualmente_trabajo==="on"||input.actualmente_trabajo==="true";
   if(ongoing)data.fecha_fin=null;
   if(!data.fecha_inicio||!/^\d{4}-\d{2}-\d{2}$/.test(data.fecha_inicio)||Number.isNaN(Date.parse(data.fecha_inicio+"T12:00:00Z")))return fail("Ingresá una fecha de inicio válida.");
   if(data.fecha_fin&&(!/^\d{4}-\d{2}-\d{2}$/.test(data.fecha_fin)||Number.isNaN(Date.parse(data.fecha_fin+"T12:00:00Z"))))return fail("La fecha de finalización no es válida.");
   if(data.fecha_fin&&data.fecha_fin<data.fecha_inicio)return fail("La fecha final no puede ser anterior a la inicial.");
  }
  if(item===itemTables.idioma&&(!data.nombre||!data.nivel))return fail("Completá el idioma y nivel.");
  if(item===itemTables.capacitacion&&(!data.nombre||!data.tipo))return fail("Completá el tipo y nombre de la capacitación.");
  if(data.anio!==undefined && data.anio!==null &&(!Number.isInteger(data.anio)||data.anio<1900||data.anio>2100))return fail("Año inválido.");
  if(id){
   const found=await db(item.table,{select:item.key,[item.key]:"eq."+id,id_perfil:"eq."+prof.id_perfil,limit:1});
   if(!found.length)return fail("No existe ese registro en tu perfil.",404);
   await db(item.table,{[item.key]:"eq."+id,id_perfil:"eq."+prof.id_perfil},data,"PATCH");
  }else await db(item.table,{},[{id_perfil:prof.id_perfil,...data}],"POST");
  return response({ok:true,message:"Información profesional actualizada."});
 }
 // CU05: guarda PDF del currículum en Storage privado.
if(action==="student-cv-upload"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const filename=safeField(input.filename,200);
  const base64=String(input.file_base64||"");
  if(!/\.pdf$/i.test(filename)||base64.length>7000000||base64.length<12)return fail("Seleccioná un archivo PDF de hasta 5 MB.");
  let bytes;try{bytes=Uint8Array.from(atob(base64), c=>c.charCodeAt(0));}catch{return fail("Archivo PDF inválido.");}
  if(bytes.length>5242880||bytes.length<5||[37,80,68,70,45].some((v,i)=>bytes[i]!==v))return fail("El archivo debe ser un PDF válido de hasta 5 MB.");
  const path=auth.student.id_estudiante+"/"+crypto.randomUUID()+".pdf";
  const url=BASE+"/storage/v1/object/cv-estudiantes/"+path;
  const put=await fetch(url,{method:"POST",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY,"content-type":"application/pdf","x-upsert":"false"},body:bytes});
  if(!put.ok){console.error("Storage upload failed",put.status);return fail("No se pudo guardar el archivo PDF.",502);}
  const old=(await db("curriculum_vitae",{select:"id_cv,ruta_archivo",id_estudiante:"eq."+auth.student.id_estudiante,limit:1}))[0];
  try{
   const cv={nombre_archivo:filename,formato:"PDF",tamano_bytes:bytes.length,ruta_archivo:path,fecha_carga:new Date().toISOString()};
   if(old) await db("curriculum_vitae",{id_cv:"eq."+old.id_cv},cv,"PATCH");
   else await db("curriculum_vitae",{},[{id_estudiante:auth.student.id_estudiante,...cv}],"POST");
  }catch(err){
    await fetch(url,{method:"DELETE",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY}}).catch(()=>{});
    throw err;
  }
  if(old?.ruta_archivo){
   await fetch(BASE+"/storage/v1/object/cv-estudiantes/"+old.ruta_archivo,{method:"DELETE",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY}}).catch(()=>{});
  }
  return response({ok:true,message:"Currículum guardado correctamente."});
 }
 // CU05: elimina el CV asociado al estudiante.
if(action==="student-cv-remove"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const current=(await db("curriculum_vitae",{select:"id_cv,ruta_archivo",id_estudiante:"eq."+auth.student.id_estudiante,limit:1}))[0];
  if(!current)return fail("No tenés un currículum cargado.",404);
  // Supabase Storage API elimina el archivo físico además de sus metadatos.
  if(current.ruta_archivo){
   const removed=await fetch(BASE+"/storage/v1/object/cv-estudiantes/"+current.ruta_archivo,{
    method:"DELETE",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY}
   });
   if(!removed.ok && removed.status!==404)return fail("No se pudo eliminar el archivo del almacenamiento.",502);
  }
  await db("curriculum_vitae",{id_cv:"eq."+current.id_cv,id_estudiante:"eq."+auth.student.id_estudiante},null,"DELETE");
  return response({ok:true,message:"Currículum eliminado correctamente."});
 }
 // CU05: obtiene una URL temporal de acceso al CV.
if(action==="student-cv-view"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const cv=(await db("curriculum_vitae",{select:"ruta_archivo",id_estudiante:"eq."+auth.student.id_estudiante,limit:1}))[0];
  if(!cv)return fail("Todavía no cargaste tu currículum.",404);
  const r=await fetch(BASE+"/storage/v1/object/sign/cv-estudiantes/"+cv.ruta_archivo,{method:"POST",headers:{"apikey":ADMIN_KEY,"authorization":"Bearer "+ADMIN_KEY,"content-type":"application/json"},body:JSON.stringify({expiresIn:120})});
  const payload=await r.json();
  if(!r.ok||!payload.signedURL)return fail("No se pudo abrir el currículum.",502);
  const raw=String(payload.signedURL);
  const path=/^https?:\/\//.test(raw)?raw:("/storage/v1/"+raw.replace(/^\/?storage\/v1\//,"").replace(/^\//,""));
  return response({ok:true,url:new URL(path,BASE).href});
 }
 // CU09: muestra postulaciones realizadas por el estudiante.
if(action==="student-applications"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const items=await db("postulacion",{select:"id_postulacion,id_oferta,estado,fecha_postulacion,fecha_retiro,oferta_laboral(titulo,tipo,estado,fecha_vencimiento)",id_estudiante:"eq."+auth.student.id_estudiante,order:"fecha_postulacion.desc",limit:100});
  return response({ok:true,items});
 }
 // CU08: valida y registra una postulación laboral.
if(action==="student-apply"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const id=numberId(input.offer_id);if(!id)return fail("Oferta inválida.");
  const arr=await db("oferta_laboral",{select:"id_oferta,id_empresa,estado,fecha_vencimiento,vigencia_indefinida",id_oferta:"eq."+id,limit:1});
  const offer=arr[0];
  if(!offer||offer.estado!=="Publicada"||!offer.id_empresa||(!offer.vigencia_indefinida&&(!offer.fecha_vencimiento||offer.fecha_vencimiento<pyDate())))return fail("La oferta no admite postulaciones.",409);
  const cv=await db("curriculum_vitae",{select:"id_cv",id_estudiante:"eq."+auth.student.id_estudiante,limit:1});
  if(!cv.length)return fail("Primero tenés que cargar tu currículum.",409);
  const previous=await db("postulacion",{select:"id_postulacion",id_estudiante:"eq."+auth.student.id_estudiante,id_oferta:"eq."+id,limit:1});
  if(previous.length)return fail("Ya te postulaste a esta oferta y no podés volver a postularte.",409);
  try{await db("postulacion",{},[{id_estudiante:auth.student.id_estudiante,id_oferta:id,estado:"Activa"}],"POST");}
  catch{return fail("No se pudo postular. Verificá si ya existe una postulación.",409);}
  return response({ok:true,message:"Postulación registrada correctamente."});
 }
 // CU20: retira una postulación realizada.
if(action==="student-withdraw"){
  const auth=await studentForRequest(req);if(!auth)return fail("Iniciá sesión como estudiante.",401);
  const id=numberId(input.application_id);if(!id)return fail("Postulación inválida.");
  const arr=await db("postulacion",{select:"id_postulacion,id_oferta,estado",id_postulacion:"eq."+id,id_estudiante:"eq."+auth.student.id_estudiante,limit:1});
  if(!arr.length||arr[0].estado!=="Activa")return fail("Esta postulación ya no se puede retirar.",409);
  const offer=(await db("oferta_laboral",{select:"estado,fecha_vencimiento,vigencia_indefinida",id_oferta:"eq."+arr[0].id_oferta,limit:1}))[0];
  if(!offer||offer.estado!=="Publicada"||(!offer.vigencia_indefinida&&(!offer.fecha_vencimiento||offer.fecha_vencimiento<pyDate())))
   return fail("Solo podés retirar postulaciones mientras la oferta esté vigente.",409);
  const changed=await db("postulacion",{id_postulacion:"eq."+id,id_estudiante:"eq."+auth.student.id_estudiante,estado:"eq.Activa"},{estado:"Retirada",fecha_retiro:new Date().toISOString()},"PATCH");
  if(!changed.length)return fail("Esta postulación ya fue modificada.",409);
  return response({ok:true,message:"Postulación retirada. No podrás volver a postularte a la misma oferta."});
 }

 // CU18: genera un enlace temporal de recuperación por correo.
if(action==="password-reset-request"){
  const email=safeField(input.correo,200).toLowerCase();
  if(!validEmail(email))return fail("Ingresá un correo válido.");
  if(!gmailConfigured())return fail("La recuperación por correo aún no está configurada. Consultá con Secretaría Académica.",503);
  const generic="Si el correo está registrado, recibirás un enlace para restablecer la contraseña.";
  const users=await db("usuario",{select:"id_usuario,correo,habilitado",correo:"eq."+email,limit:1});
  const user=users[0];
  if(!user||!user.habilitado)return response({ok:true,message:generic});
  const raw=b64(crypto.getRandomValues(new Uint8Array(32)));
  const expiry=new Date(Date.now()+30*60000).toISOString();
  const hash=await sha256B64(raw);
  const records=await db("token_recuperacion",{},[{id_usuario:user.id_usuario,token_hash:hash,fecha_expiracion:expiry,usado:false}],"POST");
  const link="https://bolsa-laboral-universitaria-web-v1.vercel.app/?token="+encodeURIComponent(raw)+"#restablecer";
  const delivered=await mail(user.correo,"Recuperación de contraseña - Bolsa Laboral","Para elegir una nueva contraseña, abrí este enlace válido durante 30 minutos: "+link+"\n\nSi no solicitaste este cambio, ignorá este correo.");
  if(!delivered){
   await db("token_recuperacion",{id_token:"eq."+records[0].id_token},{usado:true,fecha_uso:new Date().toISOString()},"PATCH").catch(()=>{});
   return fail("No se pudo enviar el correo de recuperación. Contactá con Secretaría Académica.",503);
  }
  return response({ok:true,message:generic});
 }
 // CU18: valida el enlace y actualiza la contraseña.
if(action==="password-reset-complete"){
  const raw=String(input.token||"").trim(),pass=String(input.password||"");
  if(!/^[A-Za-z0-9_-]{25,80}$/.test(raw)||pass.length<8||pass.length>72)return fail("Enlace o contraseña inválidos.");
  const tokenHash=await sha256B64(raw);
  const tokens=await db("token_recuperacion",{select:"id_token,id_usuario,fecha_expiracion,usado",token_hash:"eq."+tokenHash,usado:"eq.false",order:"id_token.desc",limit:1});
  const token=tokens[0];
  if(!token||!token.fecha_expiracion||Date.parse(token.fecha_expiracion+"Z")<Date.now())return fail("El enlace ha expirado o ya fue utilizado.",409);
  const used=await db("token_recuperacion",{id_token:"eq."+token.id_token,usado:"eq.false"},{usado:true,fecha_uso:new Date().toISOString()},"PATCH");
  if(!used.length)return fail("El enlace ya fue utilizado.",409);
  await db("usuario",{id_usuario:"eq."+token.id_usuario},{contrasena_hash:await passHash(pass)},"PATCH");
  return response({ok:true,message:"Contraseña actualizada. Ya podés iniciar sesión."});
 }

 // CU19: cambia la contraseña tras comprobar la actual.
if(action==="password-change"){
  const claims=await sessionFrom(req);if(!claims)return fail("Iniciá sesión.",401);
  const users=await db("usuario",{select:"id_usuario,contrasena_hash,habilitado",id_usuario:"eq."+claims.id,limit:1});
  const u=users[0];if(!u||!u.habilitado)return fail("La cuenta no está habilitada.",403);
  const current=String(input.current_password||""),pass=String(input.new_password||"");
  if(pass.length<8||pass.length>72)return fail("La nueva contraseña debe tener entre 8 y 72 caracteres.");
  if(!(await matchPass(current,u.contrasena_hash)))return fail("La contraseña actual no es correcta.",401);
  await db("usuario",{id_usuario:"eq."+u.id_usuario},{contrasena_hash:await passHash(pass)},"PATCH");
  return response({ok:true,message:"Contraseña actualizada."});
 }

 return fail("Acción no reconocida.",404);
 }catch(err){console.error("API request error",err?.message);return fail("Ocurrió un error al procesar la solicitud.",500);}
});
