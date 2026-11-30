let teacherSession = null;
let teacherAuthVersion = 0;
let teacherAuthBusy = false;
let initialTeacherEvents;
let initialTeacherTasks;

async function teacherRequest(action, data = {}, endpoint = passConnection.endpoint) {
  validatePassConnection({ endpoint });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  const version = teacherAuthVersion;
  try {
    const response = await fetch(endpoint, {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ ...data, action, token: teacherSession?.token }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error('Сервис входа недоступен. Повторите попытку.');
    const result = await response.json();
    if (version !== teacherAuthVersion) throw new Error('Сеанс изменился. Повторите действие.');
    if (result?.ok !== true) {
      if (result?.code === 'UNAUTHORIZED') lockTeacherPanel(result.error);
      if (result?.error === 'Неизвестная операция.') {
        throw new Error('Обновите Code.gs и опубликуйте новую версию Apps Script для входа по коду.');
      }
      throw new Error(result?.error || 'Сервис не подтвердил операцию.');
    }
    return result;
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) {
      throw new Error('Не удалось получить ответ таблицы. Проверьте соединение и повторите попытку.');
    }
    if (error instanceof SyntaxError) throw new Error('Проверьте адрес /exec и доступ веб-приложения Apps Script.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function lockTeacherPanel(message = '', clearPending = false) {
  teacherAuthVersion++;
  teacherSession = null;
  P = [];
  passStudents = [];
  passConnectionReady = false;
  if (clearPending) pendingExitPass = null;
  passPupilId = null;
  $('teacher-app').hidden = true;
  $('teacher-login').hidden = false;
  $('teacher-name').textContent = '';
  $('teacher-class').textContent = '';
  $('main').replaceChildren();
  $('nav').replaceChildren();
  $('exit-pass-qr').replaceChildren();
  $('exit-pass-student').textContent = '';
  $('exit-pass-departure').textContent = '';
  $('exit-pass-location').replaceChildren();
  $('exit-pass-dialog').close();
  $('teacher-login-error').textContent = message;
  $('teacher-login-code').value = '';
  try {
    sessionStorage.removeItem('school-teacher-session');
    if (clearPending) sessionStorage.removeItem('school-pass-pending');
  } catch (error) { /* In-memory login is also supported. */ }
}

function validateTeacher(teacher) {
  if (!teacher || typeof teacher.fullName !== 'string' || !teacher.fullName.trim() ||
      typeof teacher.className !== 'string' || !teacher.className.trim()) {
    throw new Error('Проверьте ФИО и класс учителя в таблице.');
  }
}

function buildTeacherPupils(students) {
  return students.map((student, index) => ({
    id: index, studentId: student.studentId, name: student.studentName, className: student.className,
    grades: subjects.map(s => ({ s, g: [], missed: 0, sick: 0 })), avg: 0, missed: 0, sick: 0,
    entry: '—', exit: '—', gtoRegistered: false, gtoDate: '', gtoArrived: false,
    social: 'Требует обновления', family: 'Не указано', support: 'Не указано', note: ''
  }));
}

async function openTeacherPanel(teacher) {
  validateTeacher(teacher);
  const result = await teacherRequest('teacherStudents');
  if (!Array.isArray(result.students) || !result.students.every(student =>
    Number.isSafeInteger(student.studentId) && student.studentId > 0 &&
    typeof student.studentName === 'string' && student.className.replace(/\s+/g, '').toUpperCase() === teacher.className
  ) || new Set(result.students.map(student => student.studentId)).size !== result.students.length) {
    throw new Error('Список учеников не соответствует классу учителя.');
  }
  if (pendingExitPass && !result.students.some(student => student.studentId === pendingExitPass.studentId &&
      student.className === pendingExitPass.className && student.studentName === pendingExitPass.studentName)) {
    pendingExitPass = null;
    try { sessionStorage.removeItem('school-pass-pending'); } catch (error) { /* Use memory. */ }
  }
  teacherSession.teacher = teacher;
  passStudents = result.students;
  P = buildTeacherPupils(passStudents);
  passConnectionReady = true;
  passConnectionMessage = '';
  page = 'home'; q = ''; filter = 'all';
  events = structuredClone(initialTeacherEvents);
  tasks = structuredClone(initialTeacherTasks);
  $('teacher-name').textContent = teacher.fullName;
  $('teacher-class').textContent = teacher.className + ' класс';
  const date = new Date();
  $('teacher-date').dateTime = date.toISOString().slice(0, 10);
  $('teacher-date').textContent = date.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', year: 'numeric' });
  $('teacher-login').hidden = true;
  $('teacher-app').hidden = false;
  $('teacher-login-code').value = '';
  try { sessionStorage.setItem('school-teacher-session', JSON.stringify(teacherSession)); } catch (error) { /* Use memory. */ }
  render();
  $('section-title').focus({ preventScroll: true });
}

async function loginTeacher(event) {
  event.preventDefault();
  if (teacherAuthBusy || !event.target.reportValidity()) return;
  const code = $('teacher-login-code').value.trim();
  teacherAuthBusy = true;
  $('teacher-login-submit').disabled = true;
  $('teacher-login-error').textContent = '';
  $('teacher-login-status').textContent = 'Проверяем код…';
  try {
    const result = await teacherRequest('teacherLogin', { code });
    if (typeof result.token !== 'string' || !/^[a-f0-9]{64}$/i.test(result.token)) {
      throw new Error('Сервис не подтвердил вход. Обновите Apps Script.');
    }
    validateTeacher(result.teacher);
    teacherSession = { token: result.token, teacher: result.teacher };
    await openTeacherPanel(result.teacher);
  } catch (error) {
    lockTeacherPanel(error.message);
    $('teacher-login-code').focus();
  } finally {
    teacherAuthBusy = false;
    $('teacher-login-submit').disabled = false;
    $('teacher-login-status').textContent = '';
  }
}

async function logoutTeacher() {
  if (passSending || teacherAuthBusy) return;
  const logout = teacherSession ? teacherRequest('teacherLogout').catch(() => {}) : Promise.resolve();
  lockTeacherPanel('', true);
  $('teacher-login-code').focus();
  await logout;
}

async function initializeTeacherAuth() {
  initialTeacherEvents = structuredClone(events);
  initialTeacherTasks = structuredClone(tasks);
  let stored;
  try { stored = JSON.parse(sessionStorage.getItem('school-teacher-session')); } catch (error) { /* Ask for a code. */ }
  if (!stored?.token) return;
  teacherSession = { token: stored.token };
  teacherAuthBusy = true;
  $('teacher-login-submit').disabled = true;
  $('teacher-login-status').textContent = 'Проверяем сеанс…';
  try {
    const result = await teacherRequest('teacherSession');
    await openTeacherPanel(result.teacher);
  } catch (error) {
    lockTeacherPanel(error.message);
  } finally {
    teacherAuthBusy = false;
    $('teacher-login-submit').disabled = false;
    $('teacher-login-status').textContent = '';
  }
}
