const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../../integration/Code.gs'), 'utf8');
const headers = [
  'id', 'studentId', 'studentName', 'className', 'exitDate', 'exitTime',
  'exitAt', 'timeZone', 'createdAt', 'version', 'type', 'qrPayload'
];
const example = {
  version: 1, type: 'school-exit-pass',
  id: 'd4f0378c-8f03-46f5-8e8c-68d74e61db3a',
  studentId: 1, studentName: 'Александров Артём', className: '9А',
  exitAt: '2026-11-27T14:30:00+03:00', timeZone: 'Europe/Moscow',
  createdAt: '2026-11-26T18:00:00.000Z'
};

function fixture(options = {}) {
  let held = false;
  let releases = 0;
  let opens = 0;
  let failFlush = options.failFlush;
  let now = Date.parse('2026-11-27T11:00:00.000Z');
  const triggers = [];
  const rows = [options.headers || [...headers]];
  const teacherRows = options.teachers || [['Класс', 'ФИО учителя', 'Пароль'], ['9А', 'Тестовый Учитель', 'TST42']];
  const accessRows = Object.hasOwn(options, 'access') ? options.access : [
    ['Класс', 'ФИО ученика', 'Пароль', 'studentId'],
    ['9А', example.studentName, 'STU41', 1], ['9А', 'Васильева София', 'STU42', 2]
  ];
  const properties = new Map(options.noSequence ? [] : [['student-id-sequence:1YXDgWlNFhS4ONq7qlo33HgIgG4rYoFKYmotsLh5cxnY', String(options.sequence ?? 2)]]);
  const token = 'a'.repeat(64);
  const hash = code => crypto.createHash('sha256').update(code).digest('hex');
  const cache = new Map([[ 'teacher-session:' + token, JSON.stringify({
    teacher: { fullName: 'Тестовый Учитель', className: '9А' }, codeHash: hash('TST42'), expiresAt: now + 21600000
  }) ]]);
  let filterWidth = options.filterWidth || 0;
  let filterHeight = 2;
  const filterCriteria = new Map(filterWidth ? [[1, { condition: 'sample filter' }]] : []);
  const filter = {
    getRange: () => ({ getRow: () => 1, getColumn: () => 1, getLastColumn: () => filterWidth, getLastRow: () => filterHeight }),
    getColumnFilterCriteria: column => filterCriteria.get(column) || null,
    remove() { assert(held); filterCriteria.clear(); },
    setColumnFilterCriteria(column, value) { filterCriteria.set(column, value); return this; }
  };
  function sheet(values) {
    return {
      getDataRange: () => ({
        getValues: () => values.map(row =>
          Array.from({ length: values[0].length }, (_, column) => row[column] ?? '')
        )
      }),
      getLastRow: () => values.length,
      getFilter: () => values === accessRows && filterWidth ? filter : null,
      getSheetId: () => 123,
      deleteRow(rowNumber) {
        assert(held);
        assert(rowNumber > 1);
        values.splice(rowNumber - 1, 1);
      },
      getRange(row, column, count = 1, width = 1) {
        return {
          createFilter() { assert(held); filterWidth = width; filterHeight = count; return filter; },
          setValue(value) { this.setValues([[value]]); },
          getValue() { return values[row - 1]?.[column - 1] ?? ''; },
          setValues(records) {
            assert(held, 'A write must hold the script lock');
            for (let r = 0; r < records.length; r++) {
              values[row - 1 + r] ??= [];
              for (let c = 0; c < records[r].length; c++) {
                values[row - 1 + r][column - 1 + c] = records[r][c];
              }
            }
          },
          getValues: () => Array.from({ length: count }, (_, r) =>
            Array.from({ length: width }, (_, c) => values[row - 1 + r]?.[column - 1 + c] ?? '')
          ),
          getFormulas: () => Array.from({ length: count }, () => Array(width).fill('')),
          setNumberFormat() {}
        };
      }
    };
  }
  const book = {
    getSpreadsheetTimeZone: () => 'UTC',
    setSpreadsheetTimeZone: zone => assert.equal(zone, 'Europe/Moscow'),
    getSheetByName(name) {
      assert.notEqual(name, 'Ученики', 'The deleted roster must never be read or recreated');
      if (name === 'Учителя') return sheet(teacherRows);
      if (name === 'Доступ учеников') return accessRows && sheet(accessRows);
      if (name === 'Пропуска') return sheet(rows);
      return null;
    }
  };
  class TestDate extends Date {
    static now() { return now; }
  }
  const context = vm.createContext({
    Date: TestDate,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties.get(key) ?? null,
      getProperties: () => Object.fromEntries(properties),
      deleteProperty: key => properties.delete(key),
      setProperty: (key, value) => { assert(held, 'ID allocation must hold the script lock'); properties.set(key, value); }
    }) },
    CacheService: { getScriptCache: () => ({
      get: key => cache.get(key) || null,
      put: (key, value) => cache.set(key, value),
      remove: key => cache.delete(key)
    }) },
    ScriptApp: {
      getProjectTriggers: () => triggers,
      newTrigger: handler => ({
        timeBased() { return this; },
        everyMinutes(minutes) { assert.equal(minutes, 1); return this; },
        create() {
          const trigger = { getHandlerFunction: () => handler };
          triggers.push(trigger);
          return trigger;
        }
      })
    },
    SpreadsheetApp: {
      openById: () => { opens++; return book; },
      flush: () => {
        if (failFlush) { failFlush = false; throw new Error('Simulated interrupted confirmation'); }
      }
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (algorithm, code) => [...crypto.createHash(algorithm).update(code).digest()],
      formatDate: (date, zone, format) => {
        assert.equal(zone, 'Europe/Moscow');
        const value = new Date(date.getTime() + 3 * 3600000).toISOString();
        return format === 'yyyy-MM-dd' ? value.slice(0, 10) : format === 'HH:mm' ? value.slice(11, 16) : value.slice(0, 19) + '+03:00';
      }
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (options.busy) return false;
          assert.equal(held, false);
          held = true;
          return true;
        },
        releaseLock: () => { held = false; releases++; }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: text => ({ setMimeType: () => text })
    }
  });
  vm.runInContext(source, context);
  return {
    rows,
    access: accessRows,
    properties,
    studentToken(id = 1) {
      const token = 'b'.repeat(62) + Number(id).toString(16).padStart(2, '0');
      const columns = Object.fromEntries((accessRows?.[0] || []).map((name, i) => [name, i]));
      const row = accessRows?.slice(1).find(row => row[columns.studentId] === id);
      properties.set('student-session:' + hash(token), JSON.stringify({
        student: { studentId: id, studentName: row?.[columns['ФИО ученика']], className: String(row?.[columns['Класс']] || '').replace(/\s+/g, '').toUpperCase() },
        codeHash: hash(row?.[columns['Пароль']] || ''), expiresAt: now + 90 * 86400000
      }));
      return token;
    },
    filterCriteria,
    get filterWidth() { return filterWidth; },
    teacherRows,
    token,
    triggers,
    failNextFlush() { failFlush = true; },
    setNow(value) { now = Date.parse(value); },
    cleanup() { return JSON.parse(JSON.stringify(context.cleanupExpiredPasses())); },
    enableCleanup() { return JSON.parse(JSON.stringify(context.enablePassCleanup())); },
    get releases() { return releases; },
    get opens() { return opens; },
    request(body) {
      const request = body && body.action === 'createPass' && !Object.hasOwn(body, 'token') ? { ...body, token } : body;
      return JSON.parse(context.doPost({ postData: { contents: JSON.stringify(request) } }));
    }
  };
}
function create(api, pass = example) {
  return api.request({ action: 'createPass', pass });
}


module.exports = { fixture, example, headers, create };
