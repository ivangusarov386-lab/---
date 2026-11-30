const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, create } = require('./helpers/pass-fixture.cjs');
const login = (api, code = 'STU41') => api.request({action:'studentLogin',code});
test('student login normalizes a private sheet code and returns no codes or password list', () => {
 const api=fixture(), result=login(api,' stu41 ');
 assert.equal(result.ok,true); assert.equal(result.student.studentId,1);
 assert.match(result.token,/^[a-f0-9]{64}$/);
 assert.equal(result.expiresAt-Date.parse('2026-11-27T11:00:00Z'),90*86400000);
 assert(!JSON.stringify(result).includes('STU41'));
 const properties=Object.fromEntries(api.properties);
 assert(!JSON.stringify(properties).includes(result.token));
 assert(!JSON.stringify(properties).includes('STU41'));
});
test('wrong code fails and login has a separate retry limit', () => {
 const api=fixture();
 for(let i=0;i<30;i++) assert.equal(login(api,'WRONG').code,'INVALID_CODE');
 assert.equal(login(api).code,'RATE_LIMITED');
 api.setNow('2026-11-27T11:02:00Z');assert.equal(login(api).ok,true);
});
test('pupil session can read only its own passes; no token and teacher tokens cannot substitute', () => {
 const api=fixture();create(api);const result=login(api);
 assert.equal(api.request({action:'studentPasses',studentId:1,className:'9А'}).code,'UNAUTHORIZED');
 assert.equal(api.request({action:'studentPasses',token:api.token}).code,'UNAUTHORIZED');
 assert.equal(api.request({action:'studentPasses',token:result.token,studentId:2,className:'9А'}).code,'FORBIDDEN');
 assert.equal(api.request({action:'studentPasses',token:result.token,studentId:1,className:'9Ц'}).code,'FORBIDDEN');
 assert.equal(api.request({action:'studentPasses',token:result.token}).passes.length,1);
 assert.equal(api.request({action:'studentSession',token:result.token}).student.studentId,1);
});
test('changing code or class, deleting a pupil, expiry and logout revoke a remembered session', () => {
 for(const change of ['code','class','delete','expire','logout']) {
  const api=fixture();const result=login(api);
  if(change==='code')api.access[1][2]='NEW41';
  if(change==='class')api.access[1][0]='9Ц';
  if(change==='delete')api.access.splice(1,1);
  if(change==='expire')api.setNow('2027-03-01T11:00:00Z');
  if(change==='logout')assert.equal(api.request({action:'studentLogout',token:result.token}).ok,true);
  assert.equal(api.request({action:'studentSession',token:result.token}).code,'UNAUTHORIZED',change);
 }
});
test('password edits and sorting keep stable student IDs; teacher access still works',()=>{
 const api=fixture();const result=login(api);api.access.push(api.access.splice(1,1)[0]);
 assert.equal(api.request({action:'studentSession',token:result.token}).student.studentId,1);
 assert.equal(api.request({action:'teacherLogin',code:'TST42'}).ok,true);
});
