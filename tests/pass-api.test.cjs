const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, example, headers, create } = require('./helpers/pass-fixture.cjs');

test('unknown actions and invalid requests are rejected without opening the spreadsheet', () => {
  const api = fixture();
  for (const request of [null, {}, {action: 'deletePass'}]) {
    assert.equal(api.request(request).ok, false);
  }
  assert.equal(api.opens, 0);
  assert.equal(api.rows.length, 1);
});

test('roster returns stable numeric IDs and exact names', () => {
  const api = fixture();
  const result = api.request({ action: 'students' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.students[0], {
    studentId: 1, studentName: example.studentName, className: '9А'
  });
});

test('pass is stored with the QR payload and native date/time values', () => {
  const api = fixture();
  assert.deepEqual(create(api), { ok: true, pass: example });
  assert.equal(api.rows.length, 2);
  const stored = Object.fromEntries(headers.map((header, index) => [header, api.rows[1][index]]));
  assert.deepEqual(JSON.parse(stored.qrPayload), example);
  assert.equal(stored.exitTime, 870 / 1440);
  assert.equal(stored.exitDate.toISOString(), '2026-11-26T21:00:00.000Z');
  assert.equal(api.releases, 1);
});

test('retries return the stored pass and conflicting reuse of ID is rejected', () => {
  const api = fixture();
  create(api);
  assert.deepEqual(create(api), { ok: true, pass: example });
  assert.equal(create(api, { ...example, exitAt: '2026-11-27T15:00:00+03:00' }).ok, false);
  assert.equal(api.rows.length, 2);
  assert.equal(api.releases, 3);
});

test('an interrupted confirmation after writing can be retried without a duplicate', () => {
  const api = fixture({ failFlush: true });
  assert.equal(create(api).ok, false);
  assert.deepEqual(create(api), { ok: true, pass: example });
  assert.equal(api.rows.length, 2);
  assert.equal(api.releases, 2);
});

test('invalid identity, dates and timestamps are rejected without writes', () => {
  const api = fixture();
  for (const change of [
    { studentId: 999 }, { studentId: '1' }, { studentName: 'Other student' },
    { className: '9Ц' }, { exitAt: '2026-02-30T14:30:00+03:00' },
    { exitAt: '2026-11-27T25:30:00+03:00' }, { timeZone: 'UTC' },
    { createdAt: '2026-02-30T18:00:00.000Z' }, { id: '=formula()' }
  ]) assert.equal(create(api, { ...example, ...change }).ok, false);
  assert.equal(api.rows.length, 1);
});

test('a busy lock and missing required columns prevent writes', () => {
  const busy = fixture({ busy: true });
  assert.equal(create(busy).ok, false);
  assert.equal(busy.rows.length, 1);
  const missing = fixture({ headers: headers.filter(field => field !== 'qrPayload') });
  assert.equal(create(missing).ok, false);
  assert.equal(missing.rows.length, 1);
  assert.equal(missing.releases, 1);
});

test('reordered columns are mapped by name', () => {
  const reversed = [...headers].reverse();
  const api = fixture({ headers: reversed });
  assert.equal(create(api).ok, true);
  assert.equal(api.rows[1][reversed.indexOf('studentId')], 1);
  assert.deepEqual(JSON.parse(api.rows[1][reversed.indexOf('qrPayload')]), example);
});

function readPasses(api, studentId = 1, className = '9А') {
  return api.request({ action: 'studentPasses', studentId, className });
}
test('studentPasses is read-only and initially empty', () => {
  const api = fixture();
  assert.deepEqual(readPasses(api), { ok: true, passes: [] });
  assert.equal(api.rows.length, 1);
  assert.equal(api.releases, 0);
});
test('a new teacher pass appears with the exact stored UTF-8 payload and original ID', () => {
  const api = fixture();
  assert.equal(readPasses(api).passes.length, 0);
  create(api);
  // Preserve whitespace and Cyrillic byte-for-byte; never reserialize a QR.
  const payload = JSON.stringify(example, null, 2);
  api.rows[1][headers.indexOf('qrPayload')] = payload;
  assert.deepEqual(readPasses(api), { ok: true, passes: [{ ...example, qrPayload: payload,
    exitDate: '2026-11-27', exitTime: '14:30', rowNumber: 2,
    sheetUrl: 'https://docs.google.com/spreadsheets/d/1YXDgWlNFhS4ONq7qlo33HgIgG4rYoFKYmotsLh5cxnY/edit#gid=123&range=A2' }] });
  assert.equal(api.rows.length, 2);
  assert.equal(api.releases, 1);
});
test('ID AND class are required, never disclose another student pass', () => {
  const api = fixture();
  create(api);
  create(api, { ...example, id: '8eeb7b42-0ef3-4ee5-bcbd-167ab1b144f3', studentId: 2, studentName: 'Васильева София' });
  assert.equal(readPasses(api).passes.length, 1);
  assert.equal(readPasses(api).passes[0].studentId, 1);
  assert.equal(readPasses(api, 2).passes[0].studentId, 2);
  for (const [id, name] of [[1, '9Ц'], ['1', '9А'], [999, '9А'], [1, '']]) {
    const result = readPasses(api, id, name);
    assert.equal(result.ok, false);
    assert.equal(result.passes, undefined);
  }
});
test('foreign and empty rows are ignored before parsing their payload', () => {
  const api = fixture();
  create(api);
  const foreign = [...api.rows[1]];
  foreign[headers.indexOf('studentId')] = 999;
  foreign[headers.indexOf('qrPayload')] = 'invalid';
  api.rows.push(foreign, Array(headers.length).fill(''));
  assert.equal(readPasses(api).passes.length, 1);
});
test('a substituted QR identity or ID is excluded with a row warning', () => {
  for (const change of [{ studentId: 2 }, { className: '9Ц' }, { id: 'another-id' }]) {
    const api = fixture(); create(api);
    api.rows[1][headers.indexOf('qrPayload')] = JSON.stringify({ ...example, ...change });
    const result = readPasses(api);
    assert.equal(result.ok, true);
    assert.deepEqual(result.passes, []);
    assert.equal(result.warnings[0].rowNumber, 2);
  }
});
test('reading reordered columns preserves IDs and orders latest exit first', () => {
  const api = fixture({ headers: [...headers].reverse() });
  create(api);
  const next = { ...example, id: '8eeb7b42-0ef3-4ee5-bcbd-167ab1b144f3', exitAt: '2026-11-28T09:15:00+03:00' };
  create(api, next);
  const result = readPasses(api);
  assert.equal(result.ok, true);
  assert.deepEqual(result.passes.map(pass => pass.id), [next.id, example.id]);
  assert.equal(result.passes[0].exitTime, '09:15');
});

test('malformed QR data for the selected student produces a row warning', () => {
  const api = fixture();
  create(api);
  api.rows[1][headers.indexOf('qrPayload')] = '{bad';
  const result = readPasses(api);
  assert.equal(result.ok, true);
  assert.deepEqual(result.passes, []);
  assert.match(result.warnings[0].message, /Повреждён/);
  assert.equal(result.warnings[0].rowNumber, 2);
});


test('a cleared old row does not hide a newly issued pass for the same pupil', () => {
  const api = fixture();
  create(api);
  // Reproduce a partial old example row left in the imported spreadsheet.
  for (let column = 4; column < headers.length; column++) api.rows[1][column] = '';
  const fresh = {
    ...example, id: '8eeb7b42-0ef3-4ee5-bcbd-167ab1b144f3',
    exitAt: '2026-11-27T23:54:00+03:00'
  };
  assert.equal(create(api, fresh).ok, true);
  const result = readPasses(api);
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 1);
  assert.equal(result.passes[0].id, fresh.id);
  assert.equal(result.passes[0].rowNumber, 3);
  assert.equal(result.passes[0].exitTime, '23:54');
  assert.equal(result.warnings[0].rowNumber, 2);
});


test('expiry starts at the scheduled exit and is enforced exactly thirty minutes later', () => {
  const api = fixture();
  create(api);
  api.setNow('2026-11-27T11:59:59.999Z');
  assert.equal(readPasses(api).passes.length, 1);
  assert.equal(api.cleanup().deletedCount, 0);
  api.setNow('2026-11-27T12:00:00.000Z');
  assert.deepEqual(readPasses(api), { ok: true, passes: [] });
  assert.equal(api.rows.length, 2, 'Read filtering works before a timer tick');
  assert.equal(api.cleanup().deletedCount, 1);
  assert.equal(api.rows.length, 1);
  assert.deepEqual(api.rows[0], headers);
  assert.equal(api.cleanup().deletedCount, 0);
});

test('background cleanup deletes adjacent expired rows from the bottom and retains future and incomplete rows', () => {
  const api = fixture();
  create(api);
  create(api, { ...example, id: '8eeb7b42-0ef3-4ee5-bcbd-167ab1b144f3',
    studentId: 2, studentName: 'Васильева София' });
  const future = { ...example, id: '8eeb7b42-0ef3-4ee5-bcbd-167ab1b144f4',
    exitAt: '2026-11-28T14:30:00+03:00' };
  create(api, future);
  const incomplete = Array(headers.length).fill('');
  incomplete[0] = 'incomplete';
  api.rows.push(incomplete);
  api.setNow('2026-11-27T12:00:00.000Z');
  assert.equal(api.cleanup().deletedCount, 2);
  assert.equal(api.rows.length, 3);
  assert.equal(api.rows[1][0], future.id);
  assert.equal(api.rows[2][0], 'incomplete');
});

test('expired passes cannot be issued again or resurrected by a retry', () => {
  const api = fixture();
  create(api);
  api.setNow('2026-11-27T12:00:00.000Z');
  assert.equal(create(api).ok, false);
  api.cleanup();
  assert.equal(create(api).ok, false);
  assert.equal(api.rows.length, 1);
});

test('enabling cleanup repeatedly creates one minute trigger and immediately cleans old passes', () => {
  const api = fixture();
  create(api);
  api.setNow('2026-11-27T12:00:00.000Z');
  assert.equal(api.enableCleanup().deletedCount, 1);
  assert.equal(api.enableCleanup().deletedCount, 0);
  assert.equal(api.triggers.length, 1);
  assert.equal(api.triggers[0].getHandlerFunction(), 'cleanupExpiredPasses');
});

test('expiry after a late Moscow exit crosses midnight without a timezone shift', () => {
  const api = fixture();
  create(api, { ...example, exitAt: '2026-11-27T23:54:00+03:00' });
  api.setNow('2026-11-27T21:23:59.999Z');
  assert.equal(readPasses(api).passes.length, 1);
  api.setNow('2026-11-27T21:24:00.000Z');
  assert.equal(readPasses(api).passes.length, 0);
  assert.equal(api.cleanup().deletedCount, 1);
});


const operation1 = 'bd84ad56-900c-4d30-90c3-dc5674993911';
const operation2 = 'bd84ad56-900c-4d30-90c3-dc5674993912';
function consume(api, options = {}) {
  return api.request({ action: 'consumePass', passId: example.id, operationId: operation1, ...options });
}

test('reader search finds active passes by FIO with flexible order and ё/е matching', () => {
  const api = fixture();
  create(api);
  const result = api.request({ action: 'searchPasses', query: 'АРТЕМ Александров' });
  assert.equal(result.ok, true);
  assert.equal(result.passes.length, 1);
  assert.equal(result.passes[0].id, example.id);
  assert.deepEqual(api.request({ action: 'searchPasses', query: 'Другой' }).passes, []);
});

test('scanning consumes one pass and immediately removes it from student and search results', () => {
  const api = fixture();
  create(api);
  const qrPayload = JSON.stringify(example);
  const result = consume(api, { qrPayload });
  assert.equal(result.ok, true);
  assert.deepEqual(result.pass, example);
  assert.equal(result.consumption.operationId, operation1);
  assert.equal(result.consumption.usedAt, '2026-11-27T11:00:00.000Z');
  assert.equal(readPasses(api).passes.length, 0);
  assert.equal(api.request({ action: 'searchPasses', query: '' }).passes.length, 0);
  assert.equal(api.rows[1][headers.indexOf('qrPayload')], qrPayload);
  assert.equal(create(api).code, 'PASS_USED');
});

test('another scan is rejected while a retry of the original operation confirms the same consumption', () => {
  const api = fixture();
  create(api);
  const first = consume(api);
  assert.equal(first.ok, true);
  assert.deepEqual(consume(api), first);
  assert.equal(consume(api, { operationId: operation2 }).code, 'PASS_USED');
});

test('a forged QR cannot consume the original pass', () => {
  const api = fixture();
  create(api);
  assert.equal(consume(api, { qrPayload: JSON.stringify({ ...example, studentName: 'Other' }) }).code, 'PASS_MISMATCH');
  assert.equal(consume(api, { qrPayload: 'https://example.com' }).code, 'PASS_MISMATCH');
  assert.equal(readPasses(api).passes.length, 1);
  assert.equal(api.rows[0].length, headers.length);
});

test('expired and missing passes are rejected by the reader', () => {
  const api = fixture();
  create(api);
  api.setNow('2026-11-27T12:00:00Z');
  assert.equal(consume(api).code, 'PASS_EXPIRED');
  assert.equal(api.request({ action: 'searchPasses', query: '' }).passes.length, 0);
  api.cleanup();
  assert.equal(consume(api).code, 'PASS_NOT_FOUND');
});

test('manual consumption survives a lost acknowledgment and never grants a second operation', () => {
  const api = fixture({ headers: [...headers, 'usedAt', 'useOperationId'] });
  create(api);
  api.failNextFlush();
  assert.equal(consume(api).ok, false);
  assert.equal(consume(api, { operationId: operation2 }).code, 'PASS_USED');
  assert.equal(consume(api).ok, true);
  assert.equal(readPasses(api).passes.length, 0);
});

test('the consumption lock prevents a busy request from changing the spreadsheet', () => {
  const api = fixture({ busy: true });
  api.rows.push([
    example.id, example.studentId, example.studentName, example.className, '', '',
    example.exitAt, example.timeZone, example.createdAt, example.version, example.type,
    JSON.stringify(example)
  ]);
  assert.equal(consume(api).ok, false);
  assert.equal(api.rows[0].length, headers.length);
});

test('consumed rows are still removed by the thirty minute cleanup', () => {
  const api = fixture();
  create(api);
  assert.equal(consume(api).ok, true);
  api.setNow('2026-11-27T12:00:00Z');
  assert.equal(api.cleanup().deletedCount, 1);
});


test('teacher login validates code and never returns a password or hash', () => {
  const api = fixture();
  for (const code of [undefined, '', 'BAD00', '=1+1']) {
    assert.equal(api.request({ action: 'teacherLogin', code }).code, 'INVALID_CODE');
  }
  const result = api.request({ action: 'teacherLogin', code: ' tst42 ' });
  assert.equal(result.ok, true);
  assert.match(result.token, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.teacher, { fullName: 'Тестовый Учитель', className: '9А' });
  assert.deepEqual(Object.keys(result).sort(), ['ok', 'teacher', 'token']);
  assert(!JSON.stringify(result).includes('TST42'));
});

test('teacher authorization rejects missing or invented tokens and expires after six hours', () => {
  const api = fixture();
  assert.equal(api.request({ action: 'createPass', pass: example, token: null }).code, 'UNAUTHORIZED');
  for (const token of [null, '', 'b'.repeat(64), '=FORMULA()']) {
    assert.equal(api.request({ action: 'teacherStudents', token }).code, 'UNAUTHORIZED');
  }
  assert.equal(api.rows.length, 1);
  const login = api.request({ action: 'teacherLogin', code: 'TST42' });
  assert.equal(api.request({ action: 'teacherSession', token: login.token }).ok, true);
  api.setNow('2026-11-27T17:00:00.000Z');
  assert.equal(api.request({ action: 'teacherSession', token: login.token }).code, 'UNAUTHORIZED');
});

test('teacher roster, pass creation and pass readback are bound to the teacher class', () => {
  const api = fixture({
    teachers: [['Класс', 'ФИО учителя', 'Пароль'], ['9ц', 'Проверочный Учитель', 'TST43']],
    access: [['Класс', 'ФИО ученика', 'Пароль'], ['9ц', 'Проверочный Ученик', 'STU43']]
  });
  const login = api.request({ action: 'teacherLogin', code: 'TST43' });
  assert.deepEqual(login.teacher, { fullName: 'Проверочный Учитель', className: '9Ц' });
  const students = api.request({ action: 'teacherStudents', token: login.token }).students;
  assert.deepEqual(students, [{ studentId: 3, studentName: 'Проверочный Ученик', className: '9Ц' }]);
  const ownPass = { ...example, ...students[0] };
  assert.equal(api.request({ action: 'createPass', pass: ownPass, token: login.token }).ok, true);
  assert.equal(api.request({ action: 'createPass', pass: example, token: login.token }).code, 'FORBIDDEN');
  assert.equal(api.request({ action: 'createPass', pass: { ...example, className: '9Ц' }, token: login.token }).ok, false);
  assert.equal(api.request({ action: 'teacherPasses', studentId: 1, className: '9А', token: login.token }).code, 'FORBIDDEN');
  const readback = api.request({ action: 'teacherPasses', ...students[0], token: login.token });
  assert.equal(readback.passes[0].id, example.id);
  assert.equal(api.rows.length, 2);
  // A second login preserves the stable ID and creates no duplicate roster row.
  api.request({ action: 'teacherLogin', code: 'TST43' });
  assert.equal(api.roster.length, 4);
});

test('teacher logout and a password change revoke existing sessions', () => {
  const api = fixture();
  const login = api.request({ action: 'teacherLogin', code: 'TST42' });
  assert.equal(api.request({ action: 'teacherLogout', token: login.token }).ok, true);
  assert.equal(api.request({ action: 'teacherSession', token: login.token }).code, 'UNAUTHORIZED');
  const second = api.request({ action: 'teacherLogin', code: 'TST42' });
  api.teacherRows[1][2] = 'TST99';
  assert.equal(api.request({ action: 'teacherStudents', token: second.token }).code, 'UNAUTHORIZED');
  assert.equal(api.request({ action: 'teacherLogin', code: 'TST42' }).code, 'INVALID_CODE');
});

test('repeated wrong login attempts are throttled and duplicate teacher codes are rejected', () => {
  const api = fixture();
  for (let index = 0; index < 15; index++) {
    assert.equal(api.request({ action: 'teacherLogin', code: 'BAD00' }).code, 'INVALID_CODE');
  }
  assert.equal(api.request({ action: 'teacherLogin', code: 'TST42' }).code, 'RATE_LIMITED');
  api.setNow('2026-11-27T11:01:00.000Z');
  assert.equal(api.request({ action: 'teacherLogin', code: 'TST42' }).ok, true);
  const duplicate = fixture({ teachers: [['Класс', 'ФИО учителя', 'Пароль'], ['9А', 'Учитель 1', 'TST42'], ['9Ц', 'Учитель 2', 'TST42']] });
  assert.equal(duplicate.request({ action: 'teacherLogin', code: 'TST42' }).ok, false);
});
