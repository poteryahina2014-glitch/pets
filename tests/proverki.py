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
LIMIT = 400          # секунд на всё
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

    def still(self):
        """дождаться конца движения: места, размеры и цвета мерить, когда экран встал"""
        self.p.evaluate("async()=>{for(let i=0;i<60&&document.getAnimations().some(x=>x.playState=='running'&&x.effect.getTiming().duration<1000);i++)await new Promise(r=>requestAnimationFrame(r))}")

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


def c15(a):
    phone = a.p.viewport_size["width"] < 600
    a.step("«Уже дала раньше» прибавляется к отметкам")
    health(a, "pr")
    card = a.p.locator(".card", has_text="Синулокс")
    was = int(re.search(r"Дано (\d+) из 16", card.inner_text()).group(1))
    marks = base(a, "[DB.tasks.length,DB.task_log.length]")
    net(a, True)
    a.click(card.locator("[data-med]"))
    a.p.locator("#mb").fill("99")
    a.click("#msave")
    expect(a.p.locator(".toast"), "Больше курса — вопрос").to_contain_text("больше, чем приёмов")
    a.p.locator("#mb").fill("5")
    if phone:
        fits(a, "Окно лекарства")
    a.click("#msave")
    expect(card, "Без связи видно сразу").to_contain_text(f"Дано {was + 5} из 16")
    a.js("async()=>{NET.off=false;await OFF.sync()}")
    net(a, False)
    sent(a)
    a.eq(base(a, "[DB.p_meds[0].given_before,DB.tasks.length,DB.task_log.length]"), [5, *marks], "В базе число, лишних задач и отметок нет")
    a.step("правка курса число не стирает, 0 — убирает")
    a.click(card.locator("[data-med]"))
    a.eq(a.p.locator("#mb").input_value(), "5", "Число в окне")
    a.p.locator("#mo").fill("после еды")
    a.click("#msave")
    expect(card, "Число осталось").to_contain_text(f"Дано {was + 5} из 16")
    a.click(card.locator("[data-med]"))
    a.p.locator("#mb").fill("0")
    a.click("#msave")
    expect(card, "Убрано").to_contain_text(f"Дано {was} из 16")
    a.step("база без 011: поля нет, курс сохраняется")
    a.js("()=>{window.OLD9=true;return PETS_T.load()}")
    a.click(a.p.locator(".card", has_text="Синулокс").locator("[data-med]"))
    a.eq(a.p.locator("#mb").count(), 0, "Поля нет")
    a.p.locator("#mo").fill("старая база")
    a.click("#msave")
    a.eq(lambda: base(a, "DB.p_meds[0].note"), "старая база", "Курс сохранён")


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
    a.js("()=>{let perm='default';window.__asked=0;Object.defineProperty(Notification,'permission',{get:()=>perm,configurable:true});Notification.requestPermission=async()=>{__asked++;return perm='granted'}}")
    a.click("#gear")
    a.step("⚙: «Напоминать о неотправленном»")
    a.eq(lambda: a.js("()=>__asked"), 0, "Разрешение спрошено без кнопки")
    high = a.js("()=>document.querySelector('.modal').offsetHeight")
    a.click("#tellOn")
    expect(a.p.locator("#tell"), "После «Разрешить»").to_have_text("✓ Включено")
    a.eq(lambda: a.js("()=>[__asked,document.querySelector('.modal').offsetHeight]"), [1, high], "Спросило один раз, окно не прыгнуло")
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


def health(a, name):
    tab(a, "health")
    a.click(f'[data-htab="{name}"]')


def fits(a, what):
    a.eq(a.js("()=>document.documentElement.scrollWidth<=innerWidth"), True, what + ": экран не шире окна")


def add_doc(a, where, names):
    """нажать «＋ документ» и выбрать файлы"""
    with a.p.expect_file_chooser() as f:
        a.click(where)
    f.value.set_files([dict(name=n, mimeType="application/pdf" if n.endswith("pdf") else "image/png", buffer=b"%PDF-1.4 test" if n.endswith("pdf") else PNG) for n in names])


def viewer(a, title):
    expect(a.p.locator(".dv .t span"), "Название документа").to_have_text(title)
    expect(a.p.locator(".dv .im img, .dv .im a"), "Документ не открылся").to_have_count(1)


def c9(a):
    a.step("поиск по приёмам и «Врач»")
    health(a, "vet")
    fits(a, "Ветклиника")
    n = a.p.locator(".vrow").count()
    a.p.locator("#q").fill("сидорчук")
    expect(a.p.locator(".vrow"), "Найдено по врачу").to_have_count(1)
    expect(a.p.locator("#qn"), "Счёт найденного").to_have_text("нашлось 1")
    expect(a.p.locator(".vrow mark"), "Подсветка").to_have_text("Сидорчук")
    a.p.locator("#q").fill("<горла> &")
    expect(a.p.locator(".vrow mark"), "Знаки < и & не ломают").to_have_text("<горла> &")
    a.js("()=>PETS_T.load()")
    a.eq(a.js("()=>document.activeElement.id+document.querySelectorAll('.vrow').length"), "q1", "Перечитали базу — поиск и курсор на месте")
    a.p.locator("#q").fill("такого нет")
    expect(a.p.locator("#rows"), "Пустой поиск").to_have_text("Не нашлось")
    a.p.locator("#q").fill("")
    expect(a.p.locator(".vrow"), "Поиск очищен").to_have_count(n)
    a.click(a.p.locator(".vrow", has_text="Повторный осмотр").locator(".nm"))
    a.p.locator("#vdr").fill("Иванчук")
    a.click("#vsave")
    a.eq(lambda: base(a, "DB.p_visits.find(v=>v.reason==='Повторный осмотр').doctor"), "Иванчук", "Врач в базе")
    a.step("следующий приём раньше самого приёма — не сохраняется")
    a.click('[data-act="newvisit"]')
    a.p.locator("#vr").fill("Дата назад")
    a.p.locator("#vn").fill("2020-01-01")
    a.click("#vsave")
    expect(a.p.locator(".toast"), "Предупреждение о дате").to_contain_text("раньше самого приёма")
    a.eq(base(a, "DB.p_visits.filter(v=>v.reason==='Дата назад').length"), 0, "В базе ничего")
    a.click("[data-close]")
    a.step("прививки")
    health(a, "vax")
    fits(a, "Прививки")
    a.eq(a.js("()=>[...document.querySelectorAll('.vx:not(.h)')].map(r=>r.querySelector('.gap').textContent+(r.classList.contains('w')?'!':''))"), ["12 мес 1 дн!", "первая"], "Промежутки, жёлтая одна")
    a.eq(a.js("()=>!!document.querySelector('.vline b').textContent"), True, "Строка «С последней прошло»")
    a.step("«＋ Прививка»: короткое окно, вакцины с прошлого раза, врач подсказывается")
    a.click('[data-act="newvax"]')
    fits(a, "Окно прививки")
    a.eq(a.js("()=>[document.querySelector('#vxc').value,document.querySelector('#vxr').value,document.querySelector('#vdn')]"), ["Нобивак Tricat Trio", "Нобивак Rabies", None], "Подставлено, лишних полей нет")
    a.eq(a.js("()=>[...document.querySelector('#vdr').list.options].map(o=>o.value).sort()"), ["Иванчук", "Петренко П. П.", "Сидорчук С. С."], "Врачи в подсказке")
    a.p.locator("#vxc").fill("")
    a.p.locator("#vxr").fill("")
    a.click("#vsave")
    expect(a.p.locator(".toast"), "Прививка без вакцины").to_contain_text("Впиши вакцину")
    a.p.locator("#vxr").fill("Дефенсор")
    a.p.locator("#vdr").fill("Иванчук")
    a.click("#vsave")
    a.eq(lambda: base(a, "DB.p_visits.filter(v=>v.day===x).map(v=>[v.reason,v.vax_complex,v.vax_rabies,v.doctor])", day()), [["Прививка: бешенство", None, "Дефенсор", "Иванчук"]], "Прививка в базе")
    a.click(a.p.locator(".vx", has_text="Дефенсор"))
    expect(a.p.locator("#vdn"), "Записанная — в полном окне").to_have_count(1)
    a.click("[data-close]")
    a.step("пустой приём не сохраняется")
    health(a, "vet")
    n = base(a, "DB.p_visits.length")
    a.click('[data-act="newvisit"]')
    a.p.locator("#vdr").fill("Иванчук")
    a.click("#vsave")
    expect(a.p.locator(".toast"), "Подсказка").to_contain_text("Приём пустой")
    expect(a.p.locator("#vr"), "Окно открыто, курсор в «Зачем пришли»").to_be_focused()
    a.eq(base(a, "DB.p_visits.length"), n, "Лишнего приёма нет")
    a.click("[data-close]")
    a.step("результаты словами: что вне нормы")
    a.eq(a.js('''()=>{const t=PETS_T.LB.textOut,z={lo:0,hi:0},o={lo:0,hi:1};
      return [t("+++",z),t("+",z),t("1–5",o),t("0–4",o),t("0-1",o),t("не обнаружено",z),t("отсутствуют",z),t("отр.",z),t("Normal",{lo:5,hi:10}),t("В работе",{lo:13,hi:43}),t("+++",{lo:null,hi:null}),t("+",{lo:0,hi:5}),t("1–5",{lo:null,hi:null}),t(">500",{lo:0,hi:5}),t("<5",{lo:0,hi:10}),t("0,5–1,5",o)]}'''),
         [True, True, True, True, False, False, False, False, False, None, None, None, None, True, None, True], "textOut")
    a.eq(a.js('''()=>{const l=(day,v)=>({day,clinic:"К",created_at:"",rows:[{g:"Г",n:"Слизь",u:"",lo:0,hi:0,v}]});
      const r=PETS_T.LB.table([l("2026-01-01","+++"),l("2026-02-01","отсутствует")]).groups[0].rows[0];return [r.was,r.cells.map(x=>x.out)]}'''), [True, [True, False]], "Строка попадает в «Были вне нормы»")
    a.step("анализ крови")
    health(a, "blood")
    expect(a.p.locator(".le i").first, "Карандаш у анализа виден").to_be_visible()
    fits(a, "Анализ крови")
    cells = "()=>[...document.querySelectorAll('.lab tbody tr:not(.g)')].map(r=>r.cells[0].firstChild.textContent+': '+[...r.cells].slice(2).map(c=>c.textContent+(c.className.includes('out')?'!':'')+(c.querySelector('.near')?' ближе':c.querySelector('.far')?' дальше':'')).join(' / '))"
    a.eq(a.js(cells), ["Креатинин: 14060–150 / 200↑! / 175↓! ближе", "Глюкоза: 4,43–6 / 5↑ / 5,5↑", "Альбумин: — / 20! / 18↓! дальше", "Гемоглобин: 13090–150 / 149↑ / 120↓", "Тромбоциты: — / в работе / 310"], "Таблица")
    a.click('[data-only="out"]')
    a.eq(a.js("()=>[...document.querySelectorAll('.lab tbody tr:not(.g)')].length"), 2, "«Были вне нормы»")
    a.click('[data-only="all"]')
    expect(a.p.locator(".miss"), "Список «Без результатов»").to_have_count(1)
    a.step("пустой анализ — только вторым нажатием")
    a.click('[data-newlab="blood"]')
    a.click("#lsave")
    expect(a.p.locator("#lsave"), "Переспросила").to_have_text("Сохранить без результатов")
    fits(a, "Окно анализа")
    a.eq(base(a, "DB.p_labs.filter(l=>l.day===x).length", day()), 0, "Первым нажатием не сохранён")
    a.p.locator("#lc").fill("Лапа")
    expect(a.p.locator("#lsave"), "Начала набирать — кнопка прежняя").to_have_text("Сохранить")
    a.click("#lsave")
    a.click("#lsave")
    a.eq(lambda: base(a, "DB.p_labs.filter(l=>l.day===x).length", day()), 1, "Вторым — сохранён")
    expect(a.p.locator(".miss"), "Виден в «Без результатов»").to_have_count(2)
    a.click(".miss >> nth=0")
    a.click("#ldel")
    a.click("#ldel")
    a.eq(lambda: base(a, "DB.p_labs.filter(l=>l.day===x).length", day()), 0, "Убран")
    a.step("новый анализ: показатели и норма из прошлого бланка")
    a.click('[data-newlab="blood"]')
    a.eq(a.js("()=>[...document.querySelectorAll('#lrs .lr')].map(r=>[...r.querySelectorAll('input')].map(i=>i.value).join('|')).slice(0,2)"), ["Креатинин||70|160|мкмоль/л", "Глюкоза||3,3|6,3|ммоль/л"], "Подставлено")
    a.p.locator('[data-k="v"]').first.fill("150,5")
    a.p.locator('[data-k="lo"]').first.fill("abc")
    a.click("#lsave")
    expect(a.p.locator(".toast"), "Норма не числом").to_contain_text("Норма — числом")
    a.p.locator('[data-k="lo"]').first.fill("70")
    a.click("#lsave")
    a.eq(lambda: base(a, "DB.p_labs.filter(l=>l.day===x).map(l=>l.rows)", day()), [[dict(g="Биохимия", n="Креатинин", u="мкмоль/л", lo=70, hi=160, v=150.5)]], "Анализ в базе — только заполненное")
    a.step("после короткого анализа список показателей полный, знакомый показатель — в своей строке")
    a.click('[data-newlab="blood"]')
    names = "()=>[...document.querySelectorAll('#lrs [data-k=n]')].map(i=>i.value).filter(Boolean)"
    a.eq(a.js(names)[:2], ["Креатинин", "Глюкоза"], "Короткий бланк не убрал остальные")
    a.eq(len(a.js(names)) > 2, True, "Подставлены все показатели клиники")
    a.click("[data-close]")
    a.eq(a.js("()=>{const r=PETS_T.LB.known('blood','Айболит',{g:'Биохимия',n:'креатинин',u:'',lo:null,hi:null,v:1}),s=DB.p_labs.filter(l=>l.kind==='blood').flatMap(l=>l.rows).find(r=>r.n==='Креатинин');return [r.n,r.u===s.u]}"), ["Креатинин", True], "Маленькая буква — та же строка")
    a.click(".le >> nth=-1")
    a.click("#ldel")
    a.click("#ldel")
    a.eq(lambda: base(a, "DB.p_labs.filter(l=>l.day===x).length", day()), 0, "Анализ удалён")
    a.step("история → приём")
    health(a, "hist")
    fits(a, "История")
    a.click(a.p.locator(".ev.tr", has_text="Чихает"))
    a.eq(a.js("()=>document.activeElement.textContent.includes('Сидорчук')"), True, "Открылся первый приём лечения")
    a.step("с клавиатуры")
    a.p.keyboard.press("Enter")
    expect(a.p.locator("#vr"), "Приём открылся по Enter").to_have_value("Чихает")


def c10(a):
    a.step("просмотр документов")
    health(a, "vet")
    a.click(a.p.locator("[data-doc]", has_text="2 документа"))
    viewer(a, "Бланк 12.10.2026, 1")
    a.click('.dv [data-n="1"]')
    viewer(a, "Бланк 12.10.2026, 2")
    a.p.keyboard.press("Escape")
    expect(a.p.locator(".dv"), "Просмотр закрылся").to_have_count(0)
    a.step("правка документа: «Отмена», Esc и «Сохранить» возвращают к нему же")
    a.click(a.p.locator("[data-doc]", has_text="2 документа"))
    a.click('.dv [data-n="1"]')
    a.click(".dv [data-e]")
    a.click("[data-close]")
    viewer(a, "Бланк 12.10.2026, 2")
    a.click(".dv [data-e]")
    a.p.keyboard.press("Escape")
    viewer(a, "Бланк 12.10.2026, 2")
    a.click(".dv [data-e]")
    a.p.locator("#dt").fill("Новое имя")
    a.click("#dsave")
    viewer(a, "Новое имя")
    a.click(".dv [data-e]")
    a.p.locator("#dt").fill("Бланк 12.10.2026, 2")
    a.click("#dsave")
    viewer(a, "Бланк 12.10.2026, 2")
    a.js("()=>history.back()")
    expect(a.p.locator(".dv"), "После правки «назад» тоже закрывает документ").to_have_count(0)
    expect(a.p.locator(".vrow").first, "Программа на месте").to_be_visible()
    a.step("кнопка «назад» закрывает документ, а не программу")
    a.click(a.p.locator("[data-doc]", has_text="2 документа"))
    viewer(a, "Бланк 12.10.2026, 1")
    a.js("()=>history.back()")
    expect(a.p.locator(".dv"), "«Назад» закрыла документ").to_have_count(0)
    expect(a.p.locator(".vrow").first, "Программа на месте").to_be_visible()
    a.step("добавить фото и PDF")
    row = a.p.locator(".vrow", has_text="Повторный осмотр")
    add_doc(a, row.locator("[data-docadd]"), ["1.png", "2.pdf"])
    a.p.locator("#dt").fill("Лист")
    a.click("#dsave")
    expect(row.locator("[data-doc]"), "Документы под приёмом").to_have_text("📄 2 документа")
    a.eq(base(a, "DB.p_docs.filter(d=>d.title.startsWith('Лист,')).map(d=>[d.title,d.mime,DB.files[d.path].slice(5,20)])"), [["Лист, 1", "image/jpeg", "image/jpeg;base"], ["Лист, 2", "application/pdf", "application/pdf"]], "Файлы в хранилище")
    a.click(row.locator("[data-doc]"))
    viewer(a, "Лист, 1")
    a.step("удалить")
    a.click(".dv [data-e]")
    a.click("#ddel")
    a.click("#ddel")
    a.eq(lambda: base(a, "[DB.p_docs.filter(d=>d.title==='Лист, 1').length,Object.keys(DB.files).length]"), [0, 4], "Документ и файл удалены")
    a.step("общий документ приёма и анализа: убрать только отсюда")
    a.click(a.p.locator(".vrow", has_text="Капли в нос").locator("[data-doc]"))
    viewer(a, "Лист приёма 02.04.2025")
    a.click(".dv [data-e]")
    a.click("#ddel")
    a.click("#ddel")
    a.eq(lambda: base(a, "DB.p_docs.filter(d=>d.title.startsWith('Лист приёма')).map(d=>d.visit_ids.length)"), [0], "У приёма убран, документ остался")
    health(a, "blood")
    a.click(".dl >> nth=0")
    viewer(a, "Лист приёма 02.04.2025")
    a.click(".dv [data-x]")
    a.step("сбой хранилища — без пустых записей")
    n = base(a, "DB.p_docs.length")
    health(a, "vet")
    a.js("()=>{NET.badUp=1}")
    add_doc(a, a.p.locator("[data-docadd]").first, ["1.png"])
    a.click("#dsave")
    expect(a.p.locator(".toast"), "Честный отказ").to_contain_text("Не удалось сохранить")
    a.eq(base(a, "DB.p_docs.length"), n, "Лишней строки нет")
    a.bad.clear()  # отказ — нарочно
    a.step("приём и анализ удалили — документы не потерялись")
    a.js("()=>{NET.badUp=0;return PETS_T.sb.from('p_visits').delete().eq('id',DB.p_visits.find(v=>v.reason==='Анализ крови').id).then(()=>PETS_T.sb.from('p_labs').delete().eq('id',DB.p_labs.find(l=>l.day==='2026-10-12').id)).then(()=>PETS_T.load())}")
    a.click("[data-lostdocs]")
    viewer(a, "Бланк 12.10.2026, 1")
    a.eq(base(a, "DB.p_docs.length"), n, "Документы на месте")


def c11(a):
    a.step("документы сами сохранились на устройстве")
    a.eq(lambda: a.js("()=>NET.down"), 3, "Скачано документов")
    net(a, True)
    reopen(a)
    health(a, "vet")
    a.click(a.p.locator("[data-doc]", has_text="2 документа"))
    viewer(a, "Бланк 12.10.2026, 1")
    a.click(".dv [data-a]")
    expect(a.p.locator(".toast"), "Добавить документ без связи").to_contain_text("только с интернетом")
    a.step("анализ без связи")
    health(a, "urine")
    a.click('[data-newlab="urine"]')
    a.click("[data-addrow]")
    a.p.locator('[data-k="n"]').fill("Проба")
    a.p.locator('[data-k="v"]').fill("отр.")
    a.click("#lsave")
    expect(a.p.locator(".lab tbody tr:not(.g)"), "Анализ на экране").to_have_count(1)
    health(a, "vet")
    reopen(a)
    health(a, "urine")
    expect(a.p.locator(".lab tbody tr:not(.g)"), "Анализ на экране после закрытия").to_have_count(1)
    a.eq(scr(a, "S.labs.filter(l=>l.kind==='urine').length"), 1, "Анализ пережил закрытие")
    a.eq(base(a, "DB.p_labs.filter(l=>l.kind==='urine').length"), 0, "В базе до связи")
    a.js("async()=>{NET.lose=1;NET.off=false;await OFF.sync()}")
    net(a, False)
    sent(a)
    a.eq(base(a, "DB.p_labs.filter(l=>l.kind==='urine').map(l=>l.rows[0].v)"), ["отр."], "В базе — один")


def c12(a):
    a.step("база ещё без обновления: всё старое работает, нового не видно")
    a.js("()=>{window.OLD=true;return PETS_T.load()}")
    health(a, "vet")
    a.eq(a.js("()=>[...document.querySelectorAll('[data-htab]')].map(b=>b.dataset.htab).join()"), "vet,vax,hist,pr", "Вкладки")
    a.eq(a.js("()=>document.querySelectorAll('.pp').length"), 0, "Кнопок документов нет")
    a.click("[data-act=newvisit]")
    a.eq(a.p.locator("#vdr").count(), 0, "Поля «Врач» нет")
    a.p.locator("#vr").fill("Узи")
    a.click("#vsave")
    a.eq(lambda: base(a, "DB.p_visits.filter(v=>v.reason==='Узи').length"), 1, "Приём записан")
    a.step("без 009: экранов и новых полей нет, профиль сохраняется")
    a.js("()=>{window.OLD=false;window.OLD9=true;return PETS_T.load()}")
    tab(a, "profile")
    a.eq(a.js("()=>[...document.querySelectorAll('[data-sheet]')].filter(b=>b.offsetParent).length"), 0, "Кнопок новых экранов нет")
    a.click("[data-act=editpet]")
    a.eq(a.p.locator("#achr,#acl,#appic").count(), 0, "Новых полей профиля нет")
    a.p.locator("#ac").fill("Рыжий")
    a.click("#asave")
    a.eq(lambda: base(a, "DB.p_pets[0].color"), "Рыжий", "Профиль сохранён")
    health(a, "vet")
    a.click("[data-act=newvisit]")
    a.eq(a.p.locator("#vk").count(), 0, "Вида приёма нет")
    a.p.locator("#vdr").fill("Врач")
    a.p.locator("#vr").fill("Без вида")
    a.click("#vsave")
    a.eq(lambda: base(a, "DB.p_visits.filter(v=>v.reason==='Без вида').length"), 1, "Приём записан")
    a.js("()=>{window.OLD9=false;return PETS_T.load()}")
    a.step("загрузка из файла: сбой посередине и повтор")
    a.js("()=>{window.OLD=false;window.confirm=()=>true;return PETS_T.load()}")
    imp = """([png,bad])=>{const up=supabase,F='data:image/jpeg;base64,'+png;NET.badUp=0;let n=0;
      if(bad)Object.defineProperty(NET,'badUp',{configurable:true,get:()=>++n>1});else{delete NET.badUp}
      return PETS_T.importData({visits:[{day:'2025-04-20',reason:'Повторный осмотр',doctor:'Врач'},{day:'2025-04-02',reason:'Чихает',doctor:'Другой'},{day:'2023-01-01',reason:'Новый',doctor:'Врач'}],
        labs:[{kind:'blood',day:'2023-01-01',clinic:'К',rows:[{g:'Биохимия',n:'X',u:'',lo:1,hi:null,v:2}]},{kind:'blood',day:'2025-06-10',note:'уже есть'},{kind:'blood',day:'2026-10-12',clinic:'Айболит',rows:[{n:'X',v:1}]}],
        docs:[{title:'А',file:F,visits:['2023-01-01','2025-04-20'],labs:[{kind:'blood',day:'2023-01-01'}]},{title:'Б',file:F,visits:['2023-01-01']},{title:'В',visits:[]}]})}"""
    got = "[DB.p_docs.filter(d=>'АБВ'.includes(d.title)).map(d=>d.title+d.visit_ids.length).join(),DB.p_labs.length,DB.p_labs.filter(l=>l.day==='2023-01-01').map(l=>l.doc_ids.length).join(),['Повторный осмотр','Чихает','Новый'].map(r=>DB.p_visits.filter(v=>v.reason===r).map(v=>v.doctor).join('+')).join()]"
    png = base64.b64encode(PNG).decode()
    a.js(imp, [png, True])
    a.eq(base(a, got), ["А2", 5, "1", "Врач,Сидорчук С. С.,Врач"], "После сбоя: успевшее на месте")
    expect(a.p.locator(".toast"), "Сказано, сколько загружено").to_contain_text("загружено 1 из 2")
    a.bad.clear()  # отказ — нарочно
    a.js(imp, [png, False])
    a.eq(base(a, got), ["А2,Б1", 5, "1", "Врач,Сидорчук С. С.,Врач"], "Повтор: догрузилось, не задвоилось")
    a.js(imp, [png, False])
    a.eq(base(a, got), ["А2,Б1", 5, "1", "Врач,Сидорчук С. С.,Врач"], "Третий раз — ничего нового")
    a.step("загрузка из файла: профиль и вид — только в пустое")
    a.js("()=>PETS_T.importData({pet:{blood:'Z',look:'Чёрный',marks:' '},visits:[{day:'2025-04-02',reason:'Чихает',kind:'uzi'},{day:'2025-11-20',reason:'Прививка',kind:'vax'},{day:'2022-01-01',reason:'Чужой вид',kind:'zzz'}]})")
    a.eq(base(a, "[DB.p_pets[0].blood,DB.p_pets[0].look,DB.p_pets[0].marks,...['2025-04-02','2025-11-20','2022-01-01'].map(d=>DB.p_visits.find(v=>v.day===d).kind)]"), ["B", "Чёрный", None, "visit", "vax", None], "Заполнено только пустое")


def text(a, sel):
    return a.p.locator(sel).inner_text()


def back(a):
    """«назад» на телефоне: закрывает экран, программа на месте"""
    a.js("()=>history.back()")
    expect(a.p.locator(".zag"), "«Назад» закрыла экран").to_have_count(0)


def c13(a):
    phone = a.p.viewport_size["width"] < 600
    a.step("«Срочно» с любой вкладки")
    for t in ("today", "health", "weight", "food", "profile"):
        tab(a, t)
        a.click("#sos")
        expect(a.p.locator(".zag h1"), "Экран «Срочно»").to_contain_text("Срочно")
        if t == "today":
            fits(a, "Срочно")
            s = text(a, "#main")
            for w in ("Айболит", "(000) 111-22-33", "(000) 444-55-66", "Болезнь-1", "Болезнь-2", "из карточки", "нет", "4,68 кг"):
                a.eq(w in s, True, f"На экране есть «{w}»")
            a.eq(a.js("()=>document.querySelectorAll('.call a[href^=\"tel:\"]').length"), 3 if phone else 0, "Номера нажимаются только на телефоне")
        if t in ("today", "weight"):
            back(a)
        else:
            a.click("[data-sheet=back]")
        a.eq(a.js("()=>document.querySelector('.tabs [aria-pressed=true]').dataset.tab"), t, "Вернулись туда же")
    a.eq(a.js("()=>document.body.classList.contains('scr')"), False, "Шапка вернулась")
    a.step("лечащий врач: УЗИ и узкий врач его не меняют, приём — меняет")
    for kind, who in (("УЗИ", "Сидорчук"), ("Узкий врач", "Сидорчук"), ("Приём", "Новый Приём")):
        health(a, "vet")
        a.click("[data-act=newvisit]")
        a.p.locator("#vr").fill("Проба " + kind)
        a.p.locator("#vdr").fill("Новый " + kind)
        if kind == "УЗИ":
            a.p.locator("#vdn").fill("Без изменений")
            a.click("#vsave")
            expect(a.p.locator(".toast"), "Без вида — вопрос").to_contain_text("Выбери, что это было")
            a.click(a.p.locator("#vk button", has_text="Анализы"))
        a.click(a.p.locator("#vk button", has_text=kind))
        a.eq(a.p.locator('#vk [aria-pressed="true"]').all_inner_texts(), [kind], "Выбран один вид")
        a.click("#vsave", click_count=2, delay=20)
        a.p.wait_for_timeout(100)
        expect(a.p.locator("#modalRoot .modal"), "Двойное «Сохранить» не открыло чужой приём").to_have_count(0)
        a.eq(base(a, "DB.p_visits.filter(v=>v.reason==='Проба '+x).length", kind), 1, "Приём один")
        a.click("#sos")
        expect(a.p.locator(".bx.dr"), "Лечащий врач после «" + kind + "»").to_contain_text(who)
        a.click("[data-sheet=back]")
    a.eq(base(a, "['УЗИ','Узкий врач','Приём'].map(k=>DB.p_visits.find(v=>v.reason==='Проба '+k).kind)"), ["uzi", "narrow", "visit"], "Вид записан")
    a.step("УЗИ с врачом без «Зачем пришли»: причина — вид")
    health(a, "vet")
    a.click("[data-act=newvisit]")
    a.eq(a.p.locator("#vc").input_value(), "Ветклиника «Айболит»", "Клиника подставлена без прошлого врача")
    a.p.locator("#vd").fill("2026-01-15")
    a.p.locator("#vdr").fill("Узист")
    a.click(a.p.locator("#vk button", has_text="УЗИ"))
    a.click("#vsave")
    expect(a.p.locator("#modalRoot .modal"), "Приём сохранился").to_have_count(0)
    reasons = "DB.p_visits.filter(v=>v.day==='2026-01-15').map(v=>[v.reason,v.kind,v.doctor])"
    a.eq(lambda: base(a, reasons), [["УЗИ", "uzi", "Узист"]], "Причина — «УЗИ»")
    a.click(a.p.locator(".vrow", has_text="Узист"))
    a.click(a.p.locator("#vk button", has_text="Анализы"))
    a.click("#vsave")
    a.eq(lambda: base(a, reasons), [["Анализы", "labs", "Узист"]], "Вид сменили — причина следом")
    a.step("«Приём» в другой клинике: врач и телефоны не перемешаны")
    a.click("[data-act=newvisit]")
    a.p.locator("#vc").fill("Клиника «Лапа»")
    a.p.locator("#vr").fill("Чужая клиника")
    a.p.locator("#vdr").fill("Залётный")
    a.click(a.p.locator("#vk button", has_text="Приём"))
    a.click("#vsave")
    a.click("#sos")
    expect(a.p.locator(".bx.dr:not(.oth)"), "Лечащий — из клиники с телефонами").to_contain_text("Новый Приём")
    expect(a.p.locator(".bx.oth"), "Другая клиника названа").to_contain_text("Клиника «Лапа»")
    expect(a.p.locator(".bx.oth"), "Врач другой клиники — отдельно").to_contain_text("Залётный")
    fits(a, "Срочно с двумя врачами")
    a.click("[data-sheet=back]")
    if phone:
        a.step("сообщение на телефоне не закрывает «Сохранить» и «Сейчас принимает»")
        over = """s=>{const t=document.querySelector('.toast').getBoundingClientRect(),b=[...document.querySelectorAll(s)].pop().getBoundingClientRect();
          return t.top<0||t.bottom>innerHeight||t.bottom>b.top&&t.top<b.bottom&&t.right>b.left&&t.left<b.right}"""
        for off in (False, True):
            net(a, off)
            a.click("[data-act=newvisit]")
            a.p.locator("#vc").fill("")
            a.click("#vsave")
            expect(a.p.locator(".toast"), "Подсказка").to_contain_text("Приём пустой")
            a.eq(a.js(over, "#vsave"), False, "«Сохранить» видно")
            a.click("[data-close]")
            a.click("#sos")
            a.js("()=>scrollTo(0,1e6)")
            a.js("()=>{if(!document.querySelector('.toast')){const e=document.createElement('div');e.className='toast';e.textContent='Сохранено';document.body.append(e)}}")
            a.eq(a.js(over, ".tk"), False, "«Сейчас принимает» видно")
            a.click("[data-sheet=back]")
        net(a, False)
    a.step("профиль: болезни, клиника, фото")
    tab(a, "profile")
    a.click("[data-act=editpet]")
    a.p.locator("#achr").fill("болезнь-3")
    a.p.locator("#acp").fill("(000) 999-88-77")
    a.p.locator("#apfile").set_input_files({"name": "1.png", "mimeType": "image/png", "buffer": PNG})
    expect(a.p.locator("#appic img"), "Фото видно в окне").to_have_count(1)
    a.click("#asave")
    a.eq(lambda: base(a, "[DB.p_pets[0].chronic,DB.p_pets[0].clinic_phone,DB.p_pets[0].blood,DB.p_pics.filter(p=>p.id===DB.p_pets[0].pic_id).length]"), ["болезнь-3", "(000) 999-88-77", "B", 1], "Профиль в базе")
    expect(a.p.locator(".ava img"), "Фото в профиле").to_have_count(1)
    a.step("«Сводка для врача»")
    a.click("[data-sheet=sum]")
    fits(a, "Сводка")
    s = text(a, ".paper")
    for w in ("Болезнь-3", "Нобивак Tricat Trio", "вне нормы", "Альбумин", "25–40", "140 (04.2025) → 200 (03.2026) → 175 (10.2026)", "УЗИ", "Без изменений", "Проба Приём"):
        a.eq(w in s, True, f"В сводке есть «{w}»")
    a.eq("Проба УЗИ" in s, False, "УЗИ — не болезнь")
    a.eq("Глюкоза" in s, False, "Показателя в норме нет")
    with a.p.expect_download() as d:
        a.click("[data-sheet=sumsave]")
    with open(d.value.path(), "rb") as f:
        pdf = f.read()
    a.eq([pdf[:8], pdf.count(b"/Type /Page "), pdf.rstrip()[-5:], len(pdf) > 60000], [b"%PDF-1.4", 1, b"%%EOF", True], "Файл PDF на одну страницу, не пустой")
    a.eq(a.p.locator(".paper").count(), 1, "Лист для файла убран")
    if not phone:
        a.js("()=>{window.print=()=>{window.P1=[document.querySelectorAll('body>.paper.pr').length,document.body.classList.contains('printing')]}}")
        a.click("[data-sheet=print]")
        a.eq(a.js("()=>window.P1"), [1, True], "Печатается лист")
        a.js("()=>dispatchEvent(new Event('afterprint'))")
        a.eq(a.js("()=>[document.querySelectorAll('.pr').length,document.body.classList.contains('printing')]"), [0, False], "После печати всё вернулось")
    a.click("[data-sheet=back]")
    a.step("«Потерялся»")
    a.click("[data-sheet=lost]")
    fits(a, "Потерялся")
    say = lambda: a.p.locator("#lostcv").get_attribute("aria-label") or ""
    a.eq(lambda: "Ответьте на это сообщение" in say(), True, "Внизу — «ответьте на сообщение»")
    a.eq(any(x in say() for x in ("000", "999")), False, "Телефона на картинке нет")
    a.eq(lambda: a.p.locator("#lostcv").get_attribute("data-photo"), "1", "Фото из профиля на картинке")
    if phone:
        a.click("[data-sheet=lostedit]")
    a.p.locator("#l-marks").fill("Белая грудка")
    a.p.locator("#l-where").fill("Парк")
    a.eq(lambda: "Белая грудка" in say() and "Где и когда: Парк" in say(), True, "Картинка меняется сразу")
    a.js("()=>PETS_T.load()")
    a.eq([a.p.locator("#l-marks").input_value(), a.p.locator("#l-where").input_value()], ["Белая грудка", "Парк"], "Обновление не стёрло набранное")
    if phone:
        a.js("()=>{navigator.canShare=()=>true;navigator.share=async d=>{window.SENT=[d.files.length,d.files[0].type,d.files[0].size>10000,Object.keys(d).join()]}}")
        a.click("[data-sheet=lostsend]")
        a.eq(lambda: a.js("()=>window.SENT||null"), [1, "image/jpeg", True, "files"], "Картинка отдана телефону")
    else:
        with a.p.expect_download() as d:
            a.click("[data-sheet=lostsave]")
        with open(d.value.path(), "rb") as f:
            a.eq(f.read(3), b"\xff\xd8\xff", "Картинка сохранена")
    back(a)
    a.eq(lambda: base(a, "[DB.p_pets[0].marks,DB.p_pets[0].look]"), ["Белая грудка", None], "Приметы — в профиле, лишнее не записано")
    a.click("[data-sheet=lost]")
    a.eq(a.js("()=>['marks','where'].map(k=>document.getElementById('l-'+k).value)"), ["Белая грудка", "Парк"], "Запомнилось")
    a.step("вкладка закрывает экран")
    if not phone:
        tab(a, "weight")
        expect(a.p.locator(".zag"), "Экран закрыт").to_have_count(0)


def c14(a):
    a.step("без связи после закрытия: все три экрана")
    tab(a, "profile")
    a.click("[data-act=editpet]")
    a.p.locator("#apfile").set_input_files({"name": "1.png", "mimeType": "image/png", "buffer": PNG})
    expect(a.p.locator("#appic img"), "Фото видно в окне").to_have_count(1)
    a.click("#asave")
    a.eq(lambda: base(a, "!!DB.p_pets[0].pic_id"), True, "Фото записано")
    a.p.wait_for_timeout(300)
    net(a, True)
    reopen(a)
    a.click("#sos")
    for w in ("Айболит", "Болезнь-1", "Сидорчук"):
        expect(a.p.locator("#main"), "Срочно без связи").to_contain_text(w)
    a.click("[data-sheet=back]")
    tab(a, "profile")
    a.click("[data-sheet=sum]")
    with a.p.expect_download():
        a.click("[data-sheet=sumsave]")
    a.click("[data-sheet=back]")
    a.click("[data-sheet=lost]")
    a.eq(lambda: a.p.locator("#lostcv").get_attribute("data-photo"), "1", "Фото без связи")
    a.click("[data-sheet=lostedit]")
    a.p.locator("#l-look").fill("Полосатый")
    a.click("[data-sheet=back]")
    a.step("без связи: болезни и приём")
    a.click("[data-act=editpet]")
    a.p.locator("#aal").fill("курица")
    a.click("#asave")
    health(a, "vet")
    a.click("[data-act=newvisit]")
    a.p.locator("#vr").fill("Проба")
    a.p.locator("#vdr").fill("Другой Врач")
    a.click(a.p.locator("#vk button", has_text="Приём"))
    a.click("#vsave")
    expect(a.p.locator("#modalRoot .modal"), "Окно закрылось").to_have_count(0)
    a.click("#sos")
    for w in ("Другой Врач", "курица"):
        expect(a.p.locator("#main"), "Новое видно сразу").to_contain_text(w)
    a.step("связь появилась — всё в базе")
    a.js("async()=>{NET.off=false;await OFF.sync()}")
    net(a, False)
    sent(a)
    a.eq(base(a, "[DB.p_pets[0].look,DB.p_pets[0].allergy,DB.p_pets[0].blood,DB.p_visits.find(v=>v.reason==='Проба').kind]"), ["Полосатый", "курица", "B", "visit"], "Дошло")


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC")
def c17(a):
    names = lambda: a.js("()=>[...document.querySelectorAll('#main .ca:first-child .list .row')].map(r=>r.querySelector('.nm').textContent.replace(/ .*?— .*?\\(/,' (')+(r.classList.contains('done')?' ✓':''))")
    a.step("«Сегодня» — по часам, без времени — в конце")
    first = names()
    hours = [re.search(r"\((\d\d:\d\d)\)", x) for x in first]
    times = [h.group(1) for h in hours if h]
    a.eq(len(times) >= 2 and times == sorted(times), True, f"Дозы по порядку: {first}")
    raw = scr(a, "S.tasks.filter(t=>t.pet&&!t.done_on&&t.due_date===x).map(t=>[t.title,t.remind_at||'99'])", day())
    want = [t for t, h in sorted(raw, key=lambda r: r[1])]
    a.eq(a.js("()=>[...document.querySelectorAll('#main .ca:first-child .list .row:not(.done) .nm')].map(e=>e.textContent)"), want, "Порядок по времени напоминания")
    a.step("отметила — строка на месте")
    a.click(a.p.locator("#main .ca:first-child .list [data-done]").first)
    a.eq(names, [first[0] + " ✓"] + first[1:], "После ✓ строки не переехали")
    a.js("()=>document.dispatchEvent(new Event('visibilitychange'))")
    a.p.wait_for_timeout(300)
    a.eq(names, [first[0] + " ✓"] + first[1:], "И после обновления данных")
    a.step("открыла вкладку снова — отмеченное внизу; сняла — вернулось на своё место")
    tab(a, "weight")
    tab(a, "today")
    a.eq(lambda: names()[0], first[1], "Первой — несделанная")
    a.eq(lambda: first[0] + " ✓" in names()[len(first) - 1:], True, "Отмеченное внизу")
    a.click(a.p.locator("#main .row.done", has_text=first[0].split(" (")[0]).locator("[data-undo]").first)
    a.eq(names, first, "Снятая отметка вернула строку на место")
    a.step("нажала «Нет связи» — ответ")
    net(a, True)
    a.click("#net-chip")
    expect(a.p.locator(".toast"), "Ответ на пометку").to_have_text("Можно записывать — отправлю, когда появится связь")
    expect(a.p.locator("#net-chip"), "Пометка на месте").to_have_text("Нет связи")


def c16(a):
    a.step("без связи и обратно — открыта обычная страница, потом ?offline, потом снова обычная")
    row = a.p.locator("#main .row").first
    expect(row, "Не открылось").to_be_visible()
    a.p.clock.install()
    a.p.goto(a.p.url + "?offline")
    expect(row, "Без связи не открылось").to_be_visible()
    a.step("пустой вес — сказано, что не так")
    tab(a, "weight")
    a.click("[data-act=newweight]")
    a.click("#wsave")
    expect(a.p.locator("#ww"), "Пустой вес").to_have_text("Напиши вес")
    a.p.locator("#wk").fill("4.6")
    a.click("#wsave")
    expect(a.p.locator(".modal"), "Окно веса не закрылось").to_have_count(0)
    tab(a, "today")
    a.click(a.p.locator("#main .ck:not(.on)").first)
    a.eq(lambda: a.js("()=>OFF.count()") >= 2, True, "Вес и доза ждут отправки")
    a.pause()
    a.p.wait_for_timeout(300)
    done = scr(a, "S.logs.filter(l=>l.status==='done').length")
    a.step("связь вернулась вместе с новым открытием — всё дошло и видно")
    a.p.goto(a.p.url.split("?")[0])
    expect(row, "Со связью не открылось").to_be_visible()
    sent(a)
    a.eq(lambda: base(a, "DB.p_weights.filter(w=>+w.kg===4.6).length"), 1, "Вес в базе — один раз")
    a.eq(lambda: base(a, "DB.p_weights.find(w=>+w.kg===4.6).pet_id===DB.p_pets[0].id"), True, "Вес — у того же кота")
    a.eq(lambda: scr(a, "S.weights.filter(w=>+w.kg===4.6).length"), 1, "Вес на экране")
    a.eq(lambda: scr(a, "S.logs.filter(l=>l.status==='done').length"), done, "Отметка дозы на экране")


def c18(a):
    a.step("новое лекарство — обычные задачи")
    add_med(a, "Капли", 2)
    a.eq(lambda: base(a, "DB.tasks.filter(t=>t.title.includes('Капли')).map(t=>[t.kind,t.repeat_unit,t.repeat_every,t.repeat_until])"),
         [["task", "day", 1, day(6)]] * 2, "Две задачи, не привычки, до конца курса")
    a.step("просроченная доза записывается своим днём")
    a.js("d=>{const t=DB.tasks.find(t=>t.title.includes('(09:00)')&&t.title.includes('Синулокс'));t.due_date=d;DB.task_log=DB.task_log.filter(l=>l.task_id!==t.id||l.day<d);return PETS_T.load()}", day(-1))
    tab(a, "today")
    row = a.p.locator("#main .alarm .row", has_text="Синулокс 50 мг — 0,5 табл. (09:00)")
    a.click(row.locator("[data-done]"))
    last = "(()=>{const t=DB.tasks.find(t=>t.title.includes('(09:00)')&&t.title.includes('Синулокс')),l=DB.task_log.filter(l=>l.task_id===t.id&&l.day>=x);return [t.due_date,l.map(l=>[l.day,l.done_on])]})()"
    a.eq(lambda: base(a, last, day(-1)), [day(), [[day(-1), day(-1)]]], "Вчерашняя доза — вчера, сегодняшняя ждёт")
    a.click(a.p.locator("#main .row", has_text="Синулокс 50 мг — 0,5 табл. (09:00)").locator("[data-done]"))
    a.eq(lambda: base(a, last, day(-1)), [day(1), [[day(-1), day(-1)], [day(), day()]]], "Обе дозы, каждая один раз")


# Читаемость: настоящий цвет каждой надписи на экране против настоящего фона под ней (норма 4,5; крупный шрифт — 3).
READ = r"""()=>{const c=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
const px=(s,b)=>{c.clearRect(0,0,1,1);c.fillStyle=`rgb(${b})`;c.fillRect(0,0,1,1);c.fillStyle=s;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data].slice(0,3)};
const lum=a=>{const f=a.map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*f[0]+.7152*f[1]+.0722*f[2]};
const bad={};let n=0;document.querySelectorAll('body *').forEach(e=>{
if(e.closest('script,style,.paper,:disabled')||![...e.childNodes].some(x=>x.nodeType==3&&/[\p{L}\d]/u.test(x.data)))return;
const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(!r.width||s.visibility=='hidden')return;n++;
const st=[];for(let x=e;x;x=x.parentElement)st.push(getComputedStyle(x).backgroundColor);let b=[255,255,255];st.reverse().forEach(z=>b=px(z,b));
const L=[lum(px(e instanceof SVGElement?s.fill:s.color,b)),lum(b)].sort((x,y)=>y-x),k=(L[0]+.05)/(L[1]+.05),z=parseFloat(s.fontSize);
if(k<(z>=24||(z>=18.6&&+s.fontWeight>=700)?3:4.5))bad[(e.className.baseVal??e.className)+' «'+e.textContent.trim().slice(0,20)+'»']=+k.toFixed(2)});
return n<5?'надписей не нашлось':Object.entries(bad).map(x=>x.join(' ')).join('; ')}"""
PALS = ("sage", "blue", "night", "dark", "own")


def c19(a):
    p = a.p
    pal = lambda: a.js("()=>document.documentElement.dataset.palette")
    bar = lambda: a.js("()=>document.querySelector('meta[name=\"theme-color\"]').content")
    acc = lambda: a.js("async()=>(await supabase.createClient().auth.getUser()).data.user.user_metadata.pets_theme")
    a.step("тему не выбирала — светлая, даже когда телефон тёмный")
    a.eq((pal(), a.js("()=>getComputedStyle(document.querySelector('header')).backgroundColor")), ("own", "rgb(29, 58, 120)"), "Светлая «Ветпаспорт»")
    p.emulate_media(color_scheme="dark")
    p.wait_for_timeout(100)
    a.eq((pal(), a.js("()=>getComputedStyle(document.documentElement).backgroundColor")), ("own", "rgb(231, 237, 244)"), "Телефон стал тёмным и сменил тему")
    a.step("пять тем в ⚙: цвет сразу, помнятся на устройстве и в аккаунте")
    a.click("#gear")
    expect(p.locator(".thm button"), "Кружков тем должно быть пять").to_have_count(5)
    size = lambda: a.js("()=>JSON.stringify(document.querySelector('.modal').getBoundingClientRect())")
    a.still()
    was, seen, bars = size(), set(), set()
    for k in PALS:
        a.click(f".thm [data-th={k}]")
        a.eq(pal, k, "Тема не включилась")
        a.eq(a.js("()=>localStorage.getItem('theme:pets_theme')"), k, "Выбор темы не запомнился на устройстве")
        a.eq(acc, k, "Выбор темы не ушёл в аккаунт")
        a.eq(size(), was, f"Окно настроек прыгнуло ({k})")
        seen.add(a.js("()=>getComputedStyle(document.documentElement).backgroundColor"))
        bars.add(bar())
    a.eq((len(seen), len(bars)), (5, 5), "Темы не отличаются цветом страницы или полоски телефона")
    a.step("без связи тема остаётся на экране, об аккаунте — честно")
    a.js("()=>{NET.off=true}")
    a.click(".thm [data-th=night]")
    expect(p.locator(".toast"), "Нет сообщения, что в аккаунт не сохранилось").to_contain_text("Не удалось сохранить тему")
    a.eq(pal(), "night", "Без связи тема не включилась")
    a.bad[:] = [x for x in a.bad if "Нет связи — это сохранится" not in x]  # эту запись в журнале программа делает нарочно
    a.step("после нового открытия тема та же")
    p.reload()
    expect(p.locator("#main .row").first, "Программа не открылась").to_be_visible()
    a.eq((pal(), bar()), ("night", "#3a2c70"), "Тема не пережила новое открытие")


def c20(a):
    p = a.p
    a.js("()=>{DB.p_pets[0].show_proc=true}")
    a.step("включить вкладку лекарств")
    a.click("#gear")
    if not p.locator("#shp").is_checked():
        a.click("#shp")
    if p.locator(".modal").count():
        a.click(".modal [data-close]")

    def look(name):
        a.step("читается: " + name)
        for k in PALS:
            a.js("k=>Themes.apply(k)", k)
            p.wait_for_timeout(30)
            a.still()
            a.eq(a.js(READ), "", f"{name}, тема {k} — бледно")
            a.eq(a.js("()=>document.documentElement.scrollWidth<=innerWidth"), True, f"{name}, тема {k} — экран едет вбок")
    for t in ("today", "weight", "food", "profile", "health"):
        tab(a, t)
        look(t)
    for h in a.js("()=>[...document.querySelectorAll('[data-htab]')].map(b=>b.dataset.htab)"):
        a.click(f'[data-htab="{h}"]')
        look("Здоровье, " + h)
    a.click("#gear")
    look("настройки")
    a.click(".modal [data-close]")
    a.click("#sos")
    look("Срочно")


def c21(a):
    p = a.p
    phone = p.viewport_size["width"] < 600
    # каждое движение записываем: что двигалось, откуда и сколько миллисекунд
    SPY = """()=>{window.AN=[];const f=Element.prototype.animate;Element.prototype.animate=function(k,o){
        AN.push({c:this.className.baseVal??this.className,id:this.id,t:(k[0]&&k[0].transform)||'',o:k[0]&&k[0].opacity,ms:o.duration});return f.apply(this,arguments)}}"""
    LEFT = "()=>document.querySelectorAll('.slider,.melt,.leaving,.moving').length"
    a.js("()=>{DB.p_pets[0].show_proc=true}")
    a.js(SPY)

    def did(code, wait=0):
        """нажать и вернуть движения, которые начались"""
        a.pause()
        a.js("()=>{AN.length=0}")
        a.js(code)
        if wait:
            p.wait_for_timeout(wait)
        return a.js("()=>AN")

    def clean():
        a.eq(lambda: a.js(LEFT), 0, "После движения остались следы")
    press = lambda s: "()=>{document.querySelector(%r).click()}" % s
    a.step("вкладки: выделение едет, экран въезжает со своей стороны, вбок не едет")
    for t, side in (("weight", 32), ("today", -32)):
        an = did(press(f".tabs [data-tab={t}]"))
        a.eq(sum(x["c"] == "slider" for x in an), 1, "Выделение вкладки не едет")
        a.eq(any(x["t"] == f"translateX({side}px)" for x in an), True, f"«{t}» въезжает не с той стороны")
        a.eq(a.js("()=>document.documentElement.scrollWidth<=innerWidth"), True, "Экран едет вбок")
        p.wait_for_timeout(260)
        clean()
    a.step("подвкладки Здоровья: ряд кнопок стоит, въезжает только то, что под ним")
    tab(a, "health")
    p.wait_for_timeout(260)
    an = did(press('[data-htab="vax"]'))
    a.eq((sum(x["c"] == "slider" for x in an), any("seg h" in x["c"] for x in an), any(x["t"] == "translateX(32px)" for x in an)), (1, False, True), "Подвкладки")
    a.step("быстрые нажатия не теряются, нажатие во время движения работает")
    a.js("()=>{for(const t of ['food','weight','profile','today','food'])document.querySelector(`.tabs [data-tab=${t}]`).click();document.querySelector('.tabs [data-tab=weight]').click();document.querySelector('[data-act=newweight]').click()}")
    a.eq(a.js("()=>[document.querySelector('.tabs [aria-pressed=true]').dataset.tab,!!document.querySelector('#modalRoot #wk')]"), ["weight", True], "Быстрые нажатия потерялись")
    a.step("окно закрывается: убрано сразу, под тающей копией всё нажимается")
    p.wait_for_timeout(300)
    a.eq(a.js("""()=>{document.querySelector('#modalRoot [data-close]').click();const l=document.querySelector('.leaving');
        const e=document.elementFromPoint(innerWidth/2,innerHeight/2);return [!!document.querySelector('#modalRoot .modal'),!!l,l.querySelectorAll('[id],[data-close]').length,!!e.closest('.leaving')]}"""),
         [False, True, 0, False], "Закрытие окна")
    p.wait_for_timeout(260)
    clean()
    a.step("новый вес: строка проявляется, остальные съезжают")
    a.click("[data-act=newweight]")
    p.locator("#wk").fill("4,5")
    p.locator("#wd").fill(day())
    a.js("()=>{AN.length=0}")
    a.click("#wsave")
    expect(p.locator(".wl .row").first, "Вес не записался").to_contain_text("4,5 кг")
    a.eq(lambda: a.js("()=>AN.some(x=>x.c==='row'&&x.o===0&&x.ms===180)&&AN.some(x=>x.c==='row'&&/^translate/.test(x.t))"), True, "Новая строка не проявилась или соседние не съехали")
    p.wait_for_timeout(400)
    a.step("удалили — строка тает")
    a.click(p.locator(".wl .row").first)
    a.click("#wdel")
    a.pause()
    a.js("()=>{AN.length=0}")
    a.click("#wdel")
    a.eq(lambda: a.js("()=>AN.some(x=>/melt/.test(x.c))"), True, "Удалённая строка не растаяла")
    p.wait_for_timeout(400)
    clean()
    a.step("отметка: галочка откликается, строка на месте, задача отмечена один раз")
    tab(a, "today")
    p.wait_for_timeout(300)
    row = p.locator(".sec [data-done]").first
    tid, y = row.get_attribute("data-done"), row.bounding_box()["y"]
    n = a.logs(tid)
    a.js("()=>{AN.length=0}")
    a.click(row)
    un = p.locator(f'[data-undo="{tid}"]').first
    expect(un, "Не отметилось").to_be_visible()
    a.eq(lambda: a.js("()=>AN.some(x=>x.c==='ck on'&&/scale/.test(x.t))"), True, "Галочка не откликнулась")
    p.wait_for_timeout(300)
    a.eq((a.logs(tid) - n, abs(un.bounding_box()["y"] - y) < 60), (1, True), "Отметка")
    a.click(un)
    expect(p.locator(f'[data-done="{tid}"]').first, "Отметка не снялась").to_be_visible()
    a.step("корм открывается из своей картинки")
    tab(a, "food")
    p.wait_for_timeout(300)
    an = did(press("[data-period]"))
    a.eq(any("modal" in x["c"] and "scale(.8)" in x["t"] for x in an), True, "Окно не из картинки")
    a.eq(a.js("()=>{const m=document.querySelector('#modalRoot .modal');return m.style.transformOrigin!==''}"), True, "Окно открывается не от картинки")
    a.click("#modalRoot [data-close]")
    a.step("документ открывается из 📄, картинка проявляется, закрывается сразу")
    health(a, "vet")
    p.wait_for_timeout(300)
    a.js("()=>{AN.length=0}")
    a.click(p.locator("[data-doc]", has_text="2 документа"))
    expect(p.locator(".dv .im img"), "Документ не открылся").to_have_count(1)
    a.eq(lambda: a.js("()=>AN.some(x=>x.c==='dv'&&x.t==='scale(.8)')&&AN.some(x=>x.c===''&&x.ms===220)"), True, "Просмотр документа без движения")
    a.click('.dv [data-n="1"]')
    a.eq(p.locator(".dv").count(), 1, "Два просмотра сразу")
    a.click(".dv [data-x]")
    expect(p.locator(".dv"), "Просмотр не закрылся").to_have_count(0)
    a.step("поиск: пока печатают, ничего не двигается")
    p.locator("#q").focus()
    an = did("()=>{const q=document.querySelector('#q');q.value='а';q.dispatchEvent(new Event('input',{bubbles:true}));return PETS_T.load()}", 200)
    a.eq([x for x in an if x["ms"] != 180 or "toast" not in x["c"]], [], "Экран двигается при наборе")
    a.js("()=>{const q=document.querySelector('#q');q.value='';q.dispatchEvent(new Event('input',{bubbles:true}));q.blur()}")
    a.step("«Срочно» и «Сводка»: въезжает и уезжает, кнопки внизу телефона стоят")
    a.click("#sos")
    p.wait_for_timeout(260)
    a.click("[data-sheet=back]")
    p.wait_for_timeout(260)
    tab(a, "profile")
    p.wait_for_timeout(260)
    a.js("()=>document.querySelector('[data-sheet=sum]').click()")
    xb = "()=>document.querySelector('.xb').getBoundingClientRect().bottom"
    if phone:
        a.eq(a.js(xb), a.js("()=>innerHeight"), "Кнопки сводки прыгают")
    a.js("()=>document.querySelector('[data-sheet=back]').click()")
    a.eq(a.js("()=>!!document.querySelector('.pcard')"), True, "Не вернулось в Профиль")
    if not phone:
        a.step("нажатие у самого края кнопки не теряется")
        tab(a, "weight")
        p.wait_for_timeout(300)
        b = p.locator("[data-act=newweight]").bounding_box()
        a.pause()
        p.mouse.move(b["x"] + 1.5, b["y"] + b["height"] / 2)
        p.mouse.down()
        p.wait_for_timeout(200)
        p.mouse.up()
        expect(p.locator("#wk"), "Нажатие у края потерялось").to_be_visible()
        a.click("#modalRoot [data-close]")
    p.wait_for_timeout(300)
    clean()
    a.step("анимация в системе выключена — движения нет")
    p.emulate_media(reduced_motion="reduce")
    an = did("()=>{document.querySelector('.tabs [data-tab=food]').click();document.querySelector('[data-period]').click();document.querySelector('#modalRoot [data-close]').click();document.querySelector('.tabs [data-tab=today]').click()}", 100)
    a.eq((an, a.js(LEFT)), ([], 0), "Движение при выключенной анимации")
    p.emulate_media(reduced_motion="no-preference")
    a.step("движение сломалось — вес всё равно записан")
    a.js("()=>{Element.prototype.animate=()=>{throw new Error('проба')}}")
    weigh(a, "4,6")
    a.eq(lambda: base(a, "DB.p_weights.some(w=>+w.kg===4.6)"), True, "Вес не записался")
    a.bad[:] = [x for x in a.bad if "проба" not in x]
    a.step("motion.js не загрузился — всё работает")
    p.route("**/motion.js", lambda r: r.abort())
    p.reload()
    expect(p.locator("#main .row").first, "Без motion.js не открылось").to_be_visible()
    weigh(a, "4,7")
    a.eq(lambda: base(a, "DB.p_weights.some(w=>+w.kg===4.7)"), True, "Без motion.js вес не записался")


def c22(a):
    p = a.p
    PRIV = "DB.tasks.filter(t=>t.title.startsWith('Прививка')).map(t=>[t.title,t.kind,t.due_date,(t.start_time||'').slice(0,5),(t.remind_at||'').slice(0,5),t.notes])[0]"
    step = lambda name: p.locator(".step", has=p.locator(".nm", has_text=re.compile("^" + name + "$")))
    a.step("шаг «Записаться» добавляется в схему и в идущий круг")
    health(a, "vax")
    a.click("[data-scheme]")
    a.click("#scall")
    a.eq(a.js("()=>[...document.querySelectorAll('.srow [data-f=t]')].map(e=>e.value)"), ["От блох", "От глистов", "Записаться: прививка", "Прививка"], "Место шага")
    p.locator(".srow.pre-row [data-f=pre]").fill("5")
    a.click("#ssave")
    expect(step("Записаться: прививка"), "Шаг не появился").to_contain_text("за 5 дней до: Прививка")
    due = scr(a, "S.steps.find(s=>s.title==='Прививка').due_on")
    expect(step("От глистов").locator(".bk"), "Записаться на таблетку").to_have_count(0)
    a.step("✓ у «Записаться» спрашивает дату; пустая не сохраняется")
    a.click(step("Записаться: прививка").locator(".dot"))
    expect(p.locator(".modal h2"), "Окно записи").to_have_text("Запись: Прививка")
    a.click("#bsave")
    expect(p.locator(".toast"), "Без даты").to_have_text("Укажи дату записи")
    for k, v in (("bd", day(12)), ("bt", "10:30"), ("bc", "Айболит"), ("bn", "Паспорт")):
        p.locator("#" + k).fill(v)
    a.click("#bsave")
    expect(step("Прививка").locator(".bk.on"), "Запись видна в шаге").to_contain_text(day(12)[8:] + "." + day(12)[5:7] + ", 10:30")
    expect(step("Записаться: прививка"), "Записаться отмечено").to_contain_text("сделано")
    a.eq(lambda: base(a, PRIV), ["Прививка: Тимофей", "event", day(12), "10:30", "08:30", "Где: Айболит\nПаспорт"], "Событие в «Задачах»")
    a.step("запись видна на «Сегодня»")
    tab(a, "today")
    expect(p.locator("#main .row", has_text="Прививка: Тимофей"), "На «Сегодня»").to_contain_text("10:30 · Айболит")
    a.step("отменила — всё как было")
    health(a, "vax")
    a.click(step("Прививка").locator(".bk"))
    a.eq(p.locator("#bn").input_value(), "Паспорт", "Заметка на месте")
    a.click("#bdel")
    a.click("#bdel")
    expect(step("Прививка").locator(".bk"), "Кнопка снова пустая").to_have_text("📅 Записалась")
    a.eq(lambda: base(a, PRIV), ["Прививка", "task", due, "", "", "Вакцинация"], "Снова задача")
    a.eq(lambda: base(a, "DB.tasks.find(t=>t.title==='Записаться: прививка').done_on"), None, "Записаться — снова напомнит")
    a.step("следующий приём в «Ветклинике», без связи")
    net(a, True)
    health(a, "vet")
    a.click(p.locator(".vrow .bk").first)
    p.locator("#bd").fill(day(25))
    a.click("#bsave")
    expect(p.locator(".vrow .bk.on"), "Запись на приём").to_have_count(1)
    net(a, False)
    sent(a)
    a.eq(base(a, "[DB.tasks.find(t=>t.title==='Ветклиника: повторный анализ').kind,DB.p_visits.find(v=>v.next_why==='повторный анализ').next_on]"), ["event", day(25)], "Дошло до базы")
    a.eq(a.js("()=>document.documentElement.scrollWidth<=innerWidth"), True, "Экран едет вбок")


CHECKS = [("Автотесты страницы", c1, 1200, 900, "/test-mock.html?test"), ("Со связью: отметки, вес, корм", c2, 1200, 900, "/test"),
          ("Без связи: новые записи, телефон", c3, 375, 812, "/test"), ("Без связи: новые записи, ПК", c3, 1200, 900, "/test"),
          ("Без связи: дозы и схема", c4, 375, 812, "/test"), ("Без связи: новый курс и доза", c5, 375, 812, "/test"),
          ("Без связи: ответ потерялся", c6, 1200, 900, "/test"), ("Без связи: спор устройств", c7, 1200, 900, "/test"),
          ("Без связи: первый раз и честные отказы", c8, 375, 812, "/test"),
          ("Здоровье: поиск, прививки, анализы, история — телефон", c9, 375, 812, "/test"), ("Здоровье: то же, ПК", c9, 1200, 900, "/test"),
          ("Документы", c10, 375, 812, "/test"), ("Документы и анализы без связи", c11, 1200, 900, "/test"),
          ("Старая база и загрузка из файла", c12, 1200, 900, "/test"),
          ("Срочно, сводка, потерялся — телефон", c13, 375, 812, "/test"), ("Срочно, сводка, потерялся — ПК", c13, 1200, 900, "/test"),
          ("Срочно, сводка, потерялся без связи", c14, 375, 812, "/test"),
          ("Уже дала раньше", c15, 375, 812, "/test"),
          ("Без связи и обратно через новое открытие", c16, 375, 812, "/test-mock.html"),
          ("«Сегодня» по часам, ответ на «Нет связи»", c17, 375, 812, "/test"),
          ("Лекарство — обычная задача, доза своим днём", c18, 375, 812, "/test"),
          ("Темы: выбор, память, без связи", c19, 375, 812, "/test"), ("Темы: всё читается — телефон", c20, 375, 812, "/test"),
          ("Темы: всё читается — ПК", c20, 1200, 900, "/test"),
          ("Плавность — телефон", c21, 375, 812, "/test"), ("Плавность — ПК", c21, 1200, 900, "/test"),
          ("Запись на прививку и приём — телефон", c22, 375, 812, "/test"), ("Запись на прививку и приём — ПК", c22, 1200, 900, "/test")]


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
