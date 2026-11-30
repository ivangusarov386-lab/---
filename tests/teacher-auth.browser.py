from playwright.sync_api import sync_playwright, expect
import json
import os
from datetime import datetime, timezone
from pathlib import Path

OUTPUT = Path(os.environ.get('TEST_ARTIFACTS', '/tmp/teacher-auth-artifacts'))
OUTPUT.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=os.environ.get('CHROMIUM_PATH', '/usr/bin/chromium'), args=['--no-sandbox'])
    context = browser.new_context(viewport={'width':1280, 'height':900})
    page = context.new_page()
    page.clock.set_fixed_time(datetime(2026, 11, 27, 11, 0, tzinfo=timezone.utc))
    errors=[]
    page.on('pageerror', lambda error: errors.append(str(error)))
    def api(data):
        return context.request.post('http://127.0.0.1:8765/api', data=json.dumps(data), headers={'Content-Type':'application/json'}).json()
    def route_api(route):
        result=api(json.loads(route.request.post_data))
        route.fulfill(status=200, content_type='application/json', body=json.dumps(result), headers={'Access-Control-Allow-Origin':'*'})
    context.route('https://script.google.com/macros/s/**/exec', route_api)
    page.goto('http://127.0.0.1:8765/classroom-demo.html')
    page.wait_for_load_state('networkidle')
    expect(page.locator('#teacher-login')).to_be_visible()
    expect(page.locator('#teacher-app')).to_be_hidden()
    expect(page.locator('#main')).to_be_empty()
    page.get_by_label('Код учителя', exact=True).fill('BAD00')
    page.get_by_role('button', name='Войти', exact=True).click()
    expect(page.locator('#teacher-login-error')).to_have_text('Неверный код учителя.')
    expect(page.locator('#teacher-app')).to_be_hidden()
    # The student code does not grant access to the teacher cabinet.
    page.get_by_label('Код учителя', exact=True).fill('STU43')
    page.get_by_role('button', name='Войти', exact=True).click()
    expect(page.locator('#teacher-login-error')).to_have_text('Неверный код учителя.')
    page.get_by_label('Код учителя', exact=True).fill('tst43')
    page.get_by_role('button', name='Войти', exact=True).click()
    expect(page.locator('#teacher-app')).to_be_visible()
    expect(page.locator('#teacher-name')).to_have_text('Проверочный Учитель')
    expect(page.locator('#teacher-class')).to_have_text('9Ц класс')
    expect(page.locator('#teacher-login-code')).to_have_value('')
    page.locator('#navigation-panel > summary').click()
    page.get_by_role('button', name='Ученики', exact=True).click()
    expect(page.locator('#main')).to_contain_text('Проверочный Ученик')
    expect(page.locator('#main')).not_to_contain_text('Александров')
    page.locator('tr[data-id="0"]').click()
    expect(page.locator('#main')).to_contain_text('Проверочный Ученик · 9Ц')
    expect(page.locator('#main')).not_to_contain_text('NaN')
    page.locator('#navigation-panel > summary').click()
    page.get_by_role('button', name='Пропуск', exact=True).click()
    page.get_by_role('button', name='Выдать пропуск', exact=True).click()
    page.get_by_label('Дата выхода', exact=True).fill('2026-11-27')
    page.get_by_label('Время выхода (Москва)', exact=True).fill('14:30')
    page.get_by_role('button', name='Создать', exact=True).click()
    expect(page.locator('#exit-pass-result')).to_be_visible()
    expect(page.locator('#exit-pass-qr svg')).to_be_visible()
    expect(page.locator('#exit-pass-title')).to_have_text('Пропуск сохранён в таблице')
    saved=api({'test':'rows'})
    assert len(saved['rows']) == 2
    stored=json.loads(saved['rows'][1][11])
    assert stored['studentName']=='Проверочный Ученик' and stored['className']=='9Ц'
    # Anonymous creation/readback is refused; a pupil session reads the same original QR.
    assert api({'action':'createPass','pass':stored})['code']=='UNAUTHORIZED'
    assert api({'action':'studentPasses','studentId':stored['studentId'],'className':'9Ц'})['code']=='UNAUTHORIZED'
    pupil=api({'action':'studentLogin','code':'STU43'})
    assert api({'action':'studentPasses','token':pupil['token'],'studentId':stored['studentId'],'className':'9Ц'})['passes'][0]['qrPayload']==saved['rows'][1][11]
    page.get_by_role('button', name='Закрыть', exact=True).click()
    page.reload()
    expect(page.locator('#teacher-name')).to_have_text('Проверочный Учитель')
    expect(page.locator('#teacher-app')).to_be_visible()
    assert 'TST43' not in page.evaluate('JSON.stringify(sessionStorage)')
    page.get_by_role('button', name='Выйти', exact=True).click()
    expect(page.locator('#teacher-login')).to_be_visible()
    expect(page.locator('#main')).to_be_empty()
    expect(page.locator('#teacher-name')).to_be_empty()
    expect(page.locator('#exit-pass-qr')).to_be_empty()
    assert page.evaluate('sessionStorage.getItem("school-teacher-session")') is None
    page.reload()
    expect(page.locator('#teacher-app')).to_be_hidden()
    # Expiry of a valid session forces fresh login after reloading.
    page.get_by_label('Код учителя', exact=True).fill('TST43')
    page.get_by_role('button', name='Войти', exact=True).click()
    expect(page.locator('#teacher-app')).to_be_visible()
    api({'test':'expire'})
    page.reload()
    expect(page.locator('#teacher-login-error')).to_contain_text('Сеанс завершён')
    expect(page.locator('#teacher-app')).to_be_hidden()
    page.set_viewport_size({'width':375,'height':812})
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.screenshot(path=str(OUTPUT / 'teacher-login-mobile.png'), full_page=True)
    # Screen-specific changes and authenticated layout also fit mobile.
    api({'test':'reset'})
    page.get_by_label('Код учителя', exact=True).fill('TST43')
    page.get_by_role('button', name='Войти', exact=True).click()
    expect(page.locator('#teacher-app')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.screenshot(path=str(OUTPUT / 'teacher-panel-mobile.png'), full_page=True)
    assert errors == [], errors
    print('PASS teacher login, role isolation, own-class roster, pass save/readback, logout, restore, expiry and mobile layout')
    browser.close()
