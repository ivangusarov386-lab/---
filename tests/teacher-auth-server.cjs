const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { fixture } = require('./helpers/pass-fixture.cjs');
function makeApi() {
 return fixture({
  teachers: [['Класс','ФИО учителя','Пароль'], ['9ц','Проверочный Учитель','TST43']],
  access: [['Класс','ФИО ученика','Пароль'], ['9ц','Проверочный Ученик','STU43']]
 });
}
let api = makeApi();
http.createServer(async (req, res) => {
 if (req.url === '/api') {
  let body = ''; for await (const chunk of req) body += chunk;
  let result;
  try {
   const data = JSON.parse(body);
   if (data.test === 'reset') { api = makeApi(); result = {ok:true}; }
   else if (data.test === 'expire') { api.setNow('2026-11-27T17:00:00.000Z'); result = {ok:true}; }
   else if (data.test === 'rows') result = {rows:api.rows, access:api.access};
   else result = api.request({...data, token: data.token ?? null});
  } catch (error) { result = {ok:false, error:error.message}; }
  res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify(result)); return;
 }
 const url = new URL(req.url, 'http://localhost');
 const file = path.join(root, decodeURIComponent(url.pathname));
 if (!file.startsWith(root + '/')) {res.writeHead(403).end();return;}
 try {
  const bytes = fs.readFileSync(file);
  const types = {'.js':'text/javascript','.html':'text/html','.css':'text/css'};
  res.writeHead(200, {'content-type':types[path.extname(file)] || 'application/octet-stream'});res.end(bytes);
 } catch {res.writeHead(404).end();}
}).listen(8765, '127.0.0.1', () => console.log('Teacher auth test server ready'));
