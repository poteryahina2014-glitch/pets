r"""Проверки Питомцев: сами нажимают кнопки в невидимом браузере (Edge) и сравнивают с тем, как должно быть.
Страница — настоящий docs\index.html, а база поддельная, в памяти (из docs\test-mock.html), без входа.
Настоящая база недоступна — чужие адреса закрыты. Первая проверка запускает и автотесты test-mock.html?test,
так что панель браузера для них не нужна.

Запуск:  py -3.12 -X utf8 tests\proverki.py            (все проверки)
         py -3.12 -X utf8 tests\proverki.py --only 3   (одна)
         --docs ПАПКА — проверить копию программы, --channel chrome — в Chrome
Ответ: 0 — всё прошло, 1 — есть ошибки в программе, 2 — проверки не запустились или не уложились во время.
Образец — Purchases\tests\proverki.py.
"""
import argparse, base64, datetime, functools, http.server, os, re, sys, threading, time, urllib.parse

sys.stdout.reconfigure(encoding="utf-8")
LIMIT = 240          # секунд на всё
WAIT = 4000          # мс на одно действие
DOCS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs")

try:
    from playwright.sync_api import sync_playwright, expect, Error as PWError
except ImportError:
    print("Нет библиотеки Playwright:  py -3.12 -m pip install -r \"1. Общее\\requirements.txt\"")
    sys.exit(2)
expect.set_options(timeout=WAIT)


def page_html(docs):
    """Настоящая страница с поддельной базой: из test-mock.html берём только заглушку Supabase (её разметка может отставать)."""
    with open(os.path.join(docs, "test-mock.html"), encoding="utf-8") as f:
        fake = re.search(r"<script>\s*// Заглушка Supabase.*?</script>", f.read(), re.S)
    with open(os.path.join(docs, "index.html"), encoding="utf-8") as f:
        html = f.read()
    html, n1 = re.subn(r"<script[^>]*supabase-js[^>]*></script>", "", html)
    html, n2 = re.subn(r'<script src="config\.js"></script>',
                       lambda m: (fake.group(0) if fake else "") + '<script>const CONFIG={url:"",key:""};</script>', html)
    if not fake or n1 != 1 or n2 != 1:
        raise RuntimeError("index.html или test-mock.html поменялись: не собрать тестовую страницу")
    return html


class App:
    """Одна чистая страница программы и действия на ней."""

    def __init__(self, browser, base, html, width=1400, height=900, path="/test"):
        self.where = "открытие"
        self.bad = []
        self.ctx = browser.new_context(viewport=dict(width=width, height=height), service_workers="block",
                                       has_touch=width < 600, is_mobile=width < 600)
        self.ctx.set_default_timeout(WAIT)
        self.ctx.route("**/*", self._net(base, html))
        p = self.p = self.ctx.new_page()
        p.on("pageerror", lambda e: self.bad.append("сбой программы: " + str(e).split("\n")[0]))
        p.on("console", lambda m: self.bad.append("ошибка в журнале: " + m.text) if m.type == "error" and "ERR_" not in m.text else None)
        p.on("dialog", lambda d: (self.bad.append("системное окно: " + d.message), d.dismiss()))
        if path != "/test":
            p.goto(base + path)
            return
        p.clock.install()
        p.goto(base + path)
        expect(p.locator("#main .row").first, "Программа не открылась").to_be_visible()

    def _net(self, base, html):
        def go(route):
            u = route.request.url
            if u == base + "/test":
                return route.fulfill(body=html, content_type="text/html; charset=utf-8")
            if u.startswith(base) or u.startswith("data:"):
                return route.continue_()
            route.abort()  # картинки и шрифты с чужих сайтов — не нужны; в базу программа ходить не может
        return go

    def step(self, text):
        self.where = text

    def pause(self):
        """человек нажимает не чаще раза в секунду (программа глушит слишком быстрые нажатия)"""
        self.p.clock.fast_forward(1000)

    def click(self, sel, **k):
        self.pause()
        (self.p.locator(sel) if isinstance(sel, str) else sel).click(**k)

    def js(self, code, arg=None):
        return self.p.evaluate(code, arg)

    def tasks(self, title):
        return self.js("t=>DB.tasks.filter(x=>x.title===t)", title)

    def logs(self, tid):
        return self.js("id=>DB.task_log.filter(l=>l.task_id===id&&l.status==='done').length", tid)

    def eq(self, got, want, msg):
        val = got() if callable(got) else got
        for _ in range(20):
            if val == want or not callable(got):
                break
            self.p.wait_for_timeout(50)
            val = got()
        if val != want:
            show = [str(x).replace("\n", " ⏎ ")[:160] for x in (want, val)]
            raise AssertionError(f"{msg}: должно быть «{show[0]}», а вышло «{show[1]}»")


# ---------------- проверки ----------------
# День в проверках — сегодняшний; D(n) — через n дней. Приложение закрыто в функцию: данные экрана — PETS_T.S(), базы — DB.
NOW = "()=>PETS_T.S()"


def day(n=0):
    return (datetime.date.today() + datetime.timedelta(days=n)).isoformat()


def tab(a, name):
    a.click(f'.tabs [data-tab="{name}"]')


def scr(a, code, arg=None):
    """посчитать по данным экрана: код видит S и x"""
    return a.js("([c,x])=>new Function('S','x','return '+c)(PETS_T.S(),x)", [code, arg])


def base(a, code, arg=None):
    return a.js("([c,x])=>new Function('DB','x','return '+c)(DB,x)", [code, arg])


def net(a, off):
    """выключить или включить связь (включить — как событие «online» в браузере)"""
    a.js("off=>{NET.off=off;dispatchEvent(new Event(off?'offline':'online'))}", off)
    expect(a.p.locator("#net-chip"), "Нет пометки «Нет связи»" if off else "Пометка «Нет связи» не ушла").to_have_count(1 if off else 0)


def sent(a):
    a.eq(lambda: a.js("()=>OFF.count()"), 0, "Осталось неотправленное")


def reopen(a, off=True, login=False):
    """закрыть и открыть приложение (вход истёк)"""
    a.js("([off,login])=>{localStorage.setItem('sb-mock-auth-token',JSON.stringify({user:{id:'u',user_metadata:{pets:{cat:'Тимофей'}}}}));NET.off=off;NET.login=login;mockKeep()}", [off, login])
    a.p.wait_for_timeout(400)
    a.p.reload()
    expect(a.p.locator("#main .row, #main .card, #main .vrow, #main .prow").first, "Не открылось").to_be_visible()


def weigh(a, kg):
    tab(a, "weight")
    a.click("[data-act=newweight]")
    a.p.locator("#wk").fill(kg)
    a.click("#wsave")
    expect(a.p.locator(".modal"), "Окно веса не закрылось").to_have_count(0)


def add_med(a, name, times=1):
    a.js("()=>localStorage.setItem('pets:htab','\"pr\"')")
    tab(a, "health")
    a.click('[data-htab="pr"]')
    a.click("[data-act=newmed]")
    a.p.locator("#mn").fill(name)
    a.p.locator("#mt").fill(str(times))
    a.click("#msave")
    expect(a.p.locator(".modal"), "Окно лекарства не закрылось").to_have_count(0)


DOSES = "DB.tasks.filter(t=>t.title.includes(x)).map(t=>[t.due_date,DB.task_log.filter(l=>l.task_id===t.id&&l.status==='done').map(l=>l.day).join()])"
DOSES_S = "S.tasks.filter(t=>t.title.includes(x)).map(t=>[t.due_date,S.logs.filter(l=>l.task_id===t.id&&l.status==='done').map(l=>l.day).join()])"


def c1(a):
    a.step("автотесты test-mock.html?test")
    a.p.wait_for_function("()=>window.TEST_RESULT", timeout=20000)
    res = a.js("()=>window.TEST_RESULT")
    bad = [r["name"] + ": " + r["info"] for r in res if not r["ok"]]
    if bad:
        raise AssertionError("красные автотесты — " + "; ".join(bad))
    a.eq(len(res) >= 3, True, "автотестов меньше 3")


def c2(a):
    """со связью всё как раньше"""
    a.step("отметить и снять")
    row = a.p.locator("#main .row", has_text="Почистить зубы")
    a.click(row.locator("[data-done]").first)
    a.eq(lambda: base(a, DOSES, "Почистить зубы"), [[day(1), day()]], "Отметка в базе")
    a.click(a.p.locator("#main .row.done", has_text="Почистить зубы").locator("[data-undo]"))
    a.eq(lambda: base(a, DOSES, "Почистить зубы"), [[day(), ""]], "Отметку сняли")
    a.step("вес, корм с картинкой, приём")
    weigh(a, "4,6")
    a.eq(lambda: base(a, "DB.p_weights.filter(w=>w.kg===4.6).length"), 1, "Взвешиваний 4,6 в базе")
    tab(a, "food")
    a.click('[data-newperiod="food"]')
    a.p.locator("#pn").fill("Новый корм")
    a.p.locator("#pfile").set_input_files(dict(name="k.png", mimeType="image/png", buffer=PNG))
    expect(a.p.locator("#ppic img"), "Картинка не показалась").to_have_count(1)
    a.click("#psave")
    a.eq(lambda: base(a, "[DB.p_periods.filter(p=>p.name==='Новый корм'&&p.pic_id).length,DB.p_pics.length,DB.p_periods.filter(p=>p.type==='food'&&!p.end_on).length]"), [1, 1, 1], "Корм с картинкой, прежний закрыт")
    expect(a.p.locator("#main .pic img"), "Картинка не видна в списке").to_have_count(1)
    a.eq(a.js("()=>OFF.count()"), 0, "Осталось неотправленное")


def c3(a):
    a.step("экран не сдвигается")
    box = a.js("()=>[document.querySelector('#main').getBoundingClientRect().y,document.documentElement.scrollHeight]")
    net(a, True)
    a.eq(a.js("()=>[document.querySelector('#main').getBoundingClientRect().y,document.documentElement.scrollHeight]"), box, "Пометка сдвинула экран")
    r = a.js("()=>{const c=document.querySelector('#net-chip').getBoundingClientRect();return c.left>=0&&c.right<=innerWidth&&c.bottom<=innerHeight}")
    a.eq(r, True, "Пометка в экране")
    a.step("вес, заметка, корм, приём без связи")
    n = scr(a, "S.weights.length")
    weigh(a, "4,72")
    a.eq(lambda: scr(a, "[S.weights.length,S.weights.filter(w=>w.kg===4.72).length]"), [n + 1, 1], "Вес на экране")
    expect(a.p.locator("#main .big"), "Последний вес").to_have_text("4,72 кг")
    tab(a, "profile")
    a.click("[data-act=newnote]")
    a.p.locator("#nt").fill("Без света")
    a.click("#nsave")
    tab(a, "food")
    a.click('[data-newperiod="litter"]')
    a.p.locator("#pn").fill("Новый наполнитель")
    a.p.locator("#pfile").set_input_files(dict(name="k.png", mimeType="image/png", buffer=PNG))
    expect(a.p.locator("#ppic img"), "Картинка не показалась").to_have_count(1)
    a.click("#psave")
    tab(a, "health")
    a.click('[data-htab="vet"]')
    a.click("[data-act=newvisit]")
    a.p.locator("#vr").fill("Осмотр ушей")
    a.p.locator("#vn").fill(day(60))
    a.click("#vsave")
    a.eq(lambda: scr(a, "S.tasks.filter(t=>t.title.includes('Осмотр ушей')).map(t=>t.due_date).sort()"), [day(30), day(60)], "Задачи приёма на экране сразу")
    a.eq(base(a, "[DB.p_weights.some(w=>w.kg===4.72),DB.p_notes.some(w=>w.title==='Без света'),DB.p_visits.some(w=>w.reason==='Осмотр ушей')]"), [False] * 3, "В базе до связи")
    expect(a.p.locator("#net-chip"), "Нет счёта неотправленного").to_contain_text("отправлю позже: 6")
    a.step("закрыть и открыть без связи, вход истёк")
    reopen(a)
    a.eq(a.p.locator("#email").count(), 0, "Выкинуло на экран входа")
    a.eq(scr(a, "[S.weights.filter(w=>w.kg===4.72).length,S.notes.filter(w=>w.title==='Без света').length,S.visits.filter(w=>w.reason==='Осмотр ушей').length]"), [1, 1, 1], "Записи пережили закрытие")
    tab(a, "food")
    expect(a.p.locator("#main .pic img"), "Картинка видна без связи").to_have_count(1)
    a.step("правка и удаление ещё не отправленного")
    tab(a, "weight")
    a.click(a.p.locator("#main .row", has_text="4,72 кг").first)
    a.p.locator("#wk").fill("4,75")
    a.click("#wsave")
    tab(a, "profile")
    a.click(a.p.locator("[data-note]", has_text="Без света"))
    a.click("#ndel")
    a.click("#ndel")
    a.eq(lambda: scr(a, "[S.weights.filter(w=>w.kg===4.75).length,S.notes.filter(w=>w.title==='Без света').length]"), [1, 0], "Правка и удаление на экране")
    a.step("связь вернулась")
    net(a, False)
    sent(a)
    a.eq(base(a, "[DB.p_weights.filter(w=>w.kg===4.75).length,DB.p_weights.filter(w=>w.kg===4.72).length,DB.p_notes.filter(w=>w.title==='Без света').length,DB.p_visits.filter(w=>w.reason==='Осмотр ушей').length,DB.tasks.filter(t=>t.title.includes('Осмотр ушей')).length,DB.p_pics.length,DB.p_periods.filter(p=>p.type==='litter'&&!p.end_on).length]"),
         [1, 0, 0, 1, 2, 1, 1], "В базе после связи")


def c4(a):
    a.step("отметить дозу, уход и шаг схемы без связи")
    net(a, True)
    dose = a.p.locator("#main .row", has_text="(09:00)")
    a.click(dose.locator("[data-done]"))
    a.eq(lambda: scr(a, DOSES_S, "(09:00)")[0][0], day(1), "Следующая доза на экране")
    a.click(a.p.locator("#main .row", has_text="От глистов").locator("[data-done]"))
    a.eq(lambda: scr(a, "S.steps.map(s=>[s.title,s.due_on,!!s.done_on])"), [["От блох", day(-10), True], ["От глистов", day(-2), True], ["Прививка", day(10), False]], "Шаг сделан, следующий сдвинулся")
    a.eq(base(a, "DB.offline_ops||[]"), [], "Отметок в базе до связи")
    a.step("закрыть, открыть, ответ на отправку потерялся")
    reopen(a)
    a.js("()=>{NET.lose=1;NET.off=false}")
    a.js("()=>OFF.sync()")
    a.eq(a.js("()=>OFF.off"), True, "Потерянный ответ — это нет связи")
    net(a, False)
    sent(a)
    days = ",".join(day(n) for n in (-3, -2, -1, 0))
    a.eq(base(a, DOSES, "(09:00)"), [[day(1), days]], "Доза в базе — одна")
    a.eq(base(a, "DB.p_steps.map(s=>[s.title,s.due_on,!!s.done_on])"), [["От блох", day(-10), True], ["От глистов", day(-2), True], ["Прививка", day(10), False]], "Схема в базе")
    a.step("отметить и снять без связи")
    net(a, True)
    a.click(a.p.locator("#main .row", has_text="(21:00)").locator("[data-done]"))
    a.eq(lambda: scr(a, DOSES_S, "(21:00)")[0][0], day(1), "Отмечено")
    a.click(a.p.locator("#main .row.done", has_text="(21:00)").locator("[data-undo]"))
    a.eq(lambda: scr(a, DOSES_S, "(21:00)")[0][0], day(), "Снято")
    net(a, False)
    sent(a)
    a.eq(base(a, DOSES, "(21:00)")[0][0], day(), "После «Снять» в базе")


def c5(a):
    a.step("новый курс и первая доза без связи")
    net(a, True)
    add_med(a, "Энтеросгель", 2)
    tab(a, "today")
    a.eq(scr(a, DOSES_S, "Энтеросгель"), [[day(), ""], [day(), ""]], "Дозы на экране сразу")
    a.click(a.p.locator("#main .row", has_text="Энтеросгель — 1 табл. (09:00)").locator("[data-done]"))
    a.eq(lambda: scr(a, DOSES_S, "Энтеросгель")[0], [day(1), day()], "Доза отмечена")
    reopen(a)
    a.eq(scr(a, DOSES_S, "Энтеросгель"), [[day(1), day()], [day(), ""]], "Курс и доза пережили закрытие")
    a.step("отправка: ответ на курс и на дозу потерялся")
    a.js("async()=>{for(let i=0;i<2;i++){NET.lose=1;NET.off=false;await OFF.sync()}}")
    net(a, False)
    sent(a)
    a.eq(base(a, DOSES, "Энтеросгель"), [[day(1), day()], [day(), ""]], "В базе: курс один, доза одна")
    a.eq(base(a, "DB.p_meds.filter(m=>m.name==='Энтеросгель').length"), 1, "Курсов в базе")
    a.step("база отказала — курс не пропадает, доза ждёт его")
    net(a, True)
    add_med(a, "Капли")
    tab(a, "today")
    a.click(a.p.locator("#main .row", has_text="Капли").locator("[data-done]"))
    a.eq(lambda: scr(a, DOSES_S, "Капли"), [[day(1), day()]], "Доза отмечена")
    a.js("()=>{window.REFUSE=PETS_T.S().meds.find(m=>m.name==='Капли').id;NET.off=false;dispatchEvent(new Event('online'))}")
    expect(a.p.locator("#net-chip"), "Нет пометки «Не отправлено»").to_have_text("Не отправлено: 1")
    a.eq(scr(a, DOSES_S, "Капли"), [[day(1), day()]], "Курс на экране")
    a.bad.clear()  # отказ базы нарочно пишется в журнал ошибок
    a.js("()=>{window.REFUSE=null}")
    a.click("#net-chip")
    a.eq(lambda: base(a, DOSES, "Капли"), [[day(1), day()]], "После отказа — курс и доза в базе")


def c6(a):
    a.step("запись со связью, ответ потерялся")
    a.js("()=>{NET.lose=1}")
    weigh(a, "4,65")
    a.eq(lambda: scr(a, "S.weights.filter(w=>w.kg===4.65).length"), 1, "Вес на экране")
    net(a, False)
    sent(a)
    a.eq(base(a, "DB.p_weights.filter(w=>w.kg===4.65).length"), 1, "Взвешиваний в базе")
    a.step("две отправки сразу")
    net(a, True)
    weigh(a, "4,66")
    a.js("async()=>{NET.off=false;await Promise.all([OFF.sync(),OFF.wake(),OFF.sync()])}")
    sent(a)
    a.eq(base(a, "DB.p_weights.filter(w=>w.kg===4.66).length"), 1, "Взвешиваний в базе")
    a.step("приём отправили, задачи удалили в «Задачах», повтор")
    net(a, True)
    tab(a, "health")
    a.click('[data-htab="vet"]')
    a.click("[data-act=newvisit]")
    a.p.locator("#vr").fill("Узи")
    a.p.locator("#vn").fill(day(60))
    a.click("#vsave")
    a.eq(lambda: a.js("()=>OFF.count()"), 1, "Ждёт отправки")
    a.js("async()=>{NET.lose=1;NET.off=false;await OFF.sync()}")
    a.eq(base(a, "DB.tasks.filter(t=>t.title.includes('Узи')).length"), 2, "Задачи приёма созданы")
    a.js("()=>OFF_PETS.drop(DB,'tasks',DB.tasks.filter(t=>t.title.includes('Узи')).map(t=>t.id))")
    net(a, False)
    sent(a)
    a.eq(base(a, "[DB.p_visits.filter(v=>v.reason==='Узи').length,DB.tasks.filter(t=>t.title.includes('Узи')).length]"), [1, 0], "Приём один, удалённые задачи не вернулись")


def c7(a):
    a.step("спор двух устройств")
    ids = base(a, "DB.p_weights.slice(0,5).map(w=>w.id)")
    med = base(a, "DB.tasks.find(t=>t.title.includes('(09:00)')).id")
    net(a, True)
    edit = """async([id,o])=>{const r=await PETS_T.sb.from('p_weights').update(o).eq('id',id);if(r.error)throw r.error}"""
    a.js(edit, [ids[0], dict(note="тут", kg=4.42)])
    a.js(edit, [ids[1], dict(note="тут")])
    a.js(edit, [ids[2], dict(note="тут")])
    a.js("async id=>{await PETS_T.sb.from('p_weights').delete().eq('id',id)}", ids[3])
    a.js(edit, [ids[4], dict(note="тут")])
    a.js("()=>PETS_T.load()")
    tab(a, "today")
    a.click(a.p.locator("#main .row", has_text="(09:00)").locator("[data-done]"))
    a.eq(lambda: scr(a, DOSES_S, "(09:00)")[0][0], day(1), "Доза отмечена здесь")
    a.step("за это время на ПК")
    a.js("""([ids,med,d,next])=>{const f=i=>DB.p_weights.find(w=>w.id===i),later=new Date(Date.now()+6e4).toISOString(),before=new Date(Date.now()-36e5).toISOString();
      Object.assign(f(ids[0]),{kg:4.44,updated_at:later});Object.assign(f(ids[1]),{note:'ПК',updated_at:later});Object.assign(f(ids[2]),{note:'ПК',updated_at:before});
      Object.assign(f(ids[3]),{note:'нужен',updated_at:later});DB.p_weights=DB.p_weights.filter(w=>w.id!==ids[4]);
      const t=DB.tasks.find(t=>t.id===med);DB.task_log.push({id:777777,task_id:med,day:d,status:'done',done_on:d,prev_due:d});t.due_date=next}""", [ids, med, day(), day(1)])
    net(a, False)
    sent(a)
    w = base(a, "Object.fromEntries(DB.p_weights.map(w=>[w.id,w]))")
    a.eq([w[ids[0]]["note"], w[ids[0]]["kg"]], ["тут", 4.44], "Разные поля — обе правки")
    a.eq(w[ids[1]]["note"], "ПК", "Новее на ПК")
    a.eq(w[ids[2]]["note"], "тут", "Новее на телефоне")
    a.eq(ids[3] in w, True, "Правили после удаления — запись осталась")
    a.eq(ids[4] in w, False, "Удалённая на ПК не вернулась")
    a.eq(base(a, DOSES, "(09:00)")[0], [day(1), ",".join(day(n) for n in (-3, -2, -1, 0))], "Доза, отмеченная на двух устройствах, — одна")


def c8(a):
    a.step("первый раз без связи")
    a.js("()=>{sessionStorage.setItem('mock',JSON.stringify({DB:{},NET:{off:true,login:true}}));return new Promise(ok=>{const r=indexedDB.deleteDatabase('pets-offline');r.onsuccess=r.onerror=r.onblocked=()=>ok()})}")
    a.p.reload()
    expect(a.p.locator("#main"), "Нет честного «Нет связи»").to_contain_text("Первый раз нужен интернет")
    a.js("()=>{NET.off=false}")
    a.click("[data-act=retry]")
    a.pause()
    expect(a.p.locator("#main .row").first, "После «Повторить» не открылось").to_be_visible()
    a.step("чего нельзя без связи — сказать честно")
    net(a, True)
    a.click("#gear")
    a.click("#out")
    expect(a.p.locator(".toast"), "Выход").to_contain_text("только с интернетом")
    a.click("#imp")
    expect(a.p.locator(".toast"), "Загрузка из файла").to_contain_text("только с интернетом")
    a.click(".modal [data-close]")
    tab(a, "profile")
    a.click("[data-act=editpet]")
    a.click("#adel")
    a.click("#adel")
    expect(a.p.locator(".toast"), "Удаление профиля").to_contain_text("Нет связи")
    a.eq(scr(a, "S.pets.length"), 1, "Профиль на месте")
    a.step("имя сменили без связи — доедет и до «Задач»")
    a.click("[data-act=editpet]")
    a.p.locator("#an").fill("Тимоша")
    a.click("#asave")
    expect(a.p.locator("#petName"), "Имя на экране").to_have_text("Тимоша")
    net(a, False)
    sent(a)
    a.eq(base(a, "DB.p_pets[0].name"), "Тимоша", "Имя в базе")
    a.eq(lambda: a.js("async()=>(await supabase.createClient().auth.getUser()).data.user.user_metadata.pets.cat"), "Тимоша", "Имя для «Задач»")


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
CHECKS = [("Автотесты страницы", c1, 1200, 900, "/test-mock.html?test"), ("Со связью: отметки, вес, корм", c2, 1200, 900, "/test"),
          ("Без связи: новые записи, телефон", c3, 375, 812, "/test"), ("Без связи: новые записи, ПК", c3, 1200, 900, "/test"),
          ("Без связи: дозы и схема", c4, 375, 812, "/test"), ("Без связи: новый курс и доза", c5, 375, 812, "/test"),
          ("Без связи: ответ потерялся", c6, 1200, 900, "/test"), ("Без связи: спор устройств", c7, 1200, 900, "/test"),
          ("Без связи: первый раз и честные отказы", c8, 375, 812, "/test")]


# ---------------- запуск ----------------
class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 64  # страница просит полтора десятка файлов сразу; при 5 часть отваливалась


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def reason(e):
    s = re.sub(r"\x1b\[[0-9;]*m", "", str(e)).strip()
    lines = [l.strip() for l in s.splitlines() if l.strip()]
    head = lines[0] if lines else type(e).__name__
    if isinstance(e, PWError):
        loc = next((l for l in lines if "waiting for" in l), "")
        return head if not loc else "не удалось нажать или дождаться: " + loc.replace("waiting for", "").strip(" -")
    return head


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--docs", default=DOCS)
    ap.add_argument("--only", type=int, choices=range(1, len(CHECKS) + 1))
    ap.add_argument("--limit", type=float, default=LIMIT)
    ap.add_argument("--channel", default="msedge")
    o = ap.parse_args()
    if not os.path.exists(os.path.join(o.docs, "test-mock.html")):
        print("Нет тестовой страницы:", os.path.join(o.docs, "test-mock.html"))
        return 2
    try:
        html = page_html(o.docs)
    except RuntimeError as e:
        print(e)
        return 2

    def too_long():
        print(f"Не уложились в {o.limit:g} с — остановлено, проверки не закончены", flush=True)
        os._exit(2)
    w = threading.Timer(o.limit, too_long)
    w.daemon = True
    w.start()

    srv = Server(("127.0.0.1", 0), functools.partial(Quiet, directory=o.docs))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    t0, bad, done = time.time(), 0, 0
    with sync_playwright() as pw:
        try:
            br = pw.chromium.launch(channel=o.channel, headless=True)
        except PWError as e:
            print("Браузер не запустился:", str(e).splitlines()[0])
            return 2
        for n, (title, fn, width, height, path) in enumerate(CHECKS, 1):
            if o.only and o.only != n:
                continue
            a, t, err = None, time.time(), None
            try:
                a = App(br, base, html, width, height, path)
                fn(a)
                if a.bad:
                    err = "; ".join(dict.fromkeys(a.bad))
            except (AssertionError, PWError) as e:
                err = reason(e) + (" | " + "; ".join(dict.fromkeys(a.bad)) if a and a.bad else "")
            except Exception as e:
                err = f"{type(e).__name__}: {e}"
            done += 1
            if err:
                bad += 1
                print(f"НЕ ПРОШЛА {n}. {title} — шаг «{a.where if a else 'открытие'}»: {err}", flush=True)
            else:
                print(f"прошла    {n}. {title} ({time.time() - t:.1f} с)", flush=True)
            if a:
                a.ctx.close()
        br.close()
    print(f"\n{'Всё прошло' if not bad else 'Не прошло: %d' % bad} — проверок {done}, {time.time() - t0:.0f} с")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
