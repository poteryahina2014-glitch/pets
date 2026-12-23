r"""Проверка «нет интернета» по-настоящему: настоящая страница, настоящие supabase-js и sw.js, а сервер программы
и сервер базы (поддельный, на этом ПК) действительно выключаются. Настоящей базы не касается.

Запуск:  py -3.12 -X utf8 tests\bez_interneta.py      (≈40 с, нужен интернет: supabase-js берётся с cdn.jsdelivr.net)
Ответ: 0 — всё прошло, 1 — ошибка.
"""
import functools, http.server, json, os, sys, threading, time, urllib.parse, uuid
from playwright.sync_api import sync_playwright, expect

sys.stdout.reconfigure(encoding="utf-8")
DOCS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs")
USER = dict(id="00000000-0000-0000-0000-0000000000aa", aud="authenticated", role="authenticated", email="t@example.com",
            user_metadata=dict(pets=dict(cat="Тимофей")))
KEY = "sb_publishable_proba"
DB = {}
SEEN = []          # запросы к базе: (метод, путь, ключ входа)
HANG = threading.Event()   # связь «есть, но не отвечает»


def session(ttl):
    return dict(access_token="token-" + uuid.uuid4().hex, refresh_token="r", token_type="bearer", expires_in=ttl, expires_at=int(time.time()) + ttl, user=USER)


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 64
    allow_reuse_address = True


class Site(http.server.SimpleHTTPRequestHandler):
    base = ""

    def log_message(self, *a):
        pass

    def do_GET(self):
        if HANG.is_set():
            time.sleep(9)
        if self.path.split("?")[0].endswith("/config.js"):
            b = f"const CONFIG={{url:'{self.base}',key:'{KEY}',vapid:''}};".encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            return self.wfile.write(b)
        super().do_GET()


class Base(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def out(self, code, data):
        b = json.dumps(data).encode()
        self.send_response(code)
        for k, v in (("Access-Control-Allow-Origin", "*"), ("Access-Control-Allow-Headers", "*, authorization"), ("Access-Control-Allow-Methods", "*"),
                     ("Content-Type", "application/json"), ("Content-Length", str(len(b)))):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(b)

    def go(self):
        if HANG.is_set():
            time.sleep(9)
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or "null") if n else None
        m = self.command
        if m == "OPTIONS":
            return self.out(200, {})
        if u.path.startswith("/auth/v1/"):
            return self.out(200, session(3600) if u.path.endswith("/token") else USER if u.path.endswith("/user") else {})
        SEEN.append((m, u.path, self.headers.get("Authorization")))
        t = u.path.rsplit("/", 1)[1]
        if "/rpc/" in u.path:
            return self.rpc(body)
        rows = DB.setdefault(t, [])
        ids = q.get("id", "")
        hit = lambda r: ids == "eq." + str(r.get("id")) or (ids.startswith("in.(") and str(r.get("id")) in ids[4:-1].split(","))
        if m == "GET":
            return self.out(200, [r for r in rows if not ids or hit(r)])
        if m == "POST":
            new = [r for r in (body if isinstance(body, list) else [body]) if not any(x["id"] == r["id"] for x in rows)]
            rows += [dict(dict(created_at="2026-12-22T00:00:00Z", updated_at=None, done_on=None, position=0), **r) for r in new]
            one = "vnd.pgrst.object" in (self.headers.get("Accept") or "")
            return self.out(201, new[0] if one else new)
        if m == "PATCH":
            for r in filter(hit, rows):
                r.update(body)
        if m == "DELETE":
            DB[t] = [r for r in rows if not hit(r)]
        self.out(200, [])

    def rpc(self, a):
        ops = DB.setdefault("offline_ops", [])
        if a["p_op"] in ops:
            return self.out(200, "repeat")
        ops.append(a["p_op"])
        t = next(r for r in DB["tasks"] if r["id"] == a["p_task"])
        t["done_on"] = a["p_day"]
        DB["task_log"].append(dict(id=len(DB["task_log"]) + 1, task_id=t["id"], day=a["p_day"], status="done", done_on=a["p_day"], prev_due=t["due_date"]))
        self.out(200, "ok")

    do_GET = do_POST = do_PATCH = do_DELETE = do_OPTIONS = go


def up(cls, port=0):
    s = Server(("127.0.0.1", port), cls)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, s.server_address[1]


def down(*ss):
    for s in ss:
        s.shutdown()
        s.server_close()


def ok(cond, text):
    print(("прошла    " if cond else "НЕ ПРОШЛА ") + text, flush=True)
    if not cond:
        raise SystemExit(1)


def seen(p):
    """на экране: новый вес и сделанная задача"""
    p.click('.tabs [data-tab="weight"]')
    w = p.locator("#main .row", has_text="4,6 кг").count()
    p.click('.tabs [data-tab="today"]')
    return w == 1 and p.locator("#main .row.done", has_text="Была").count() == 1


def asked(p):
    """приложение свернули или закрыли: попросило ли оно браузер разбудить sw.js"""
    return p.evaluate("""async()=>{const t=[];SyncManager.prototype.register=async x=>{t.push(x)};
        Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(r=>setTimeout(r,500));delete document.hidden;return t.join()}""")


def main():
    day = time.strftime("%Y-%m-%d")
    pet = str(uuid.uuid4())
    old = dict(created_at="2026-12-01T00:00:00Z", updated_at=None)
    DB.update(p_pets=[dict(old, id=pet, kind="cat", name="Тимофей", birthday=None, w_min=None, w_max=None, w_jump=None)],
              p_weights=[dict(old, id=str(uuid.uuid4()), pet_id=pet, day="2026-12-01", kg=4.5, note=None)],
              tasks=[dict(old, id=str(uuid.uuid4()), title="Была", kind="task", due_date=day, done_on=None, pet="cat", repeat_from="due", repeat_every=None, repeat_unit=None, repeat_until=None)], task_log=[])
    base, bp = up(Base)
    Site.base = f"http://127.0.0.1:{bp}"
    site, sp = up(functools.partial(Site, directory=DOCS))
    url = f"http://127.0.0.1:{sp}/"
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel="msedge", headless=True)
        ctx = br.new_context(viewport=dict(width=375, height=812))
        ctx.set_default_timeout(20000)
        expect.set_options(timeout=20000)
        ctx.add_init_script("if(!localStorage.getItem('sb-127-auth-token')&&!sessionStorage.no)localStorage.setItem('sb-127-auth-token'," + json.dumps(json.dumps(session(3600))) + ")")
        p = ctx.new_page()
        crash = []
        p.on("pageerror", lambda e: crash.append(str(e)))
        p.goto(url)
        expect(p.locator("#main .row", has_text="Была")).to_be_visible()
        p.wait_for_function("async()=>{const k=await caches.keys();if(!k.length)return false;const c=await caches.open(k[0]);return !!navigator.serviceWorker.controller&&(await c.keys()).length>=10}")
        ok(not any(k == "Bearer " + KEY for _, _, k in SEEN), "со связью: открылось, программа в кэше, без входа в базу не ходим")

        down(site, base)
        p.evaluate("()=>{const k='sb-127-auth-token',s=JSON.parse(localStorage[k]);s.expires_at=1;localStorage[k]=JSON.stringify(s)}")
        p.close()
        p = ctx.new_page()
        p.on("pageerror", lambda e: crash.append(str(e)))
        t = time.time()
        p.goto(url)
        expect(p.locator("#main .row", has_text="Была")).to_be_visible()
        ok(time.time() - t < 8, f"серверы выключены, вход истёк: открылось с данными за {time.time() - t:.1f} с")
        expect(p.locator("#net-chip")).to_contain_text("Нет связи")
        p.click('.tabs [data-tab="weight"]')
        p.click("[data-act=newweight]")
        p.fill("#wk", "4,6")
        p.click("#wsave")
        expect(p.locator("#net-chip")).to_contain_text("отправлю позже: 1")
        p.wait_for_timeout(700)
        p.click('.tabs [data-tab="today"]')
        p.locator("#main .row", has_text="Была").locator("[data-done]").click()
        expect(p.locator("#net-chip")).to_contain_text("отправлю позже: 2")
        p.wait_for_timeout(35000)  # supabase-js полминуты пробует обновить вход и сдаётся
        ok(p.locator("#email").count() == 0 and seen(p), "через 35 с не выкинуло на экран входа")
        p.close()
        p = ctx.new_page()
        p.on("pageerror", lambda e: crash.append(str(e)))
        p.goto(url)
        expect(p.locator("#net-chip")).to_contain_text("отправлю позже: 2")
        ok(seen(p), "закрыли и открыли: новый вес и отметка на месте")

        # напоминание: приложение закрыто, очередь не пуста (sw.js, tellUnsent)
        ok(asked(p) == "unsent", "без связи свернули: попросило напомнить")
        p.close()
        sw = ctx.service_workers[-1]
        sw.evaluate("async()=>{self.told=[];self.registration.showNotification=async(t,o)=>{told.push(t+'|'+o.tag)};self.perm='denied';Object.defineProperty(Notification,'permission',{get:()=>perm,configurable:true});await tellUnsent(false,50)}")
        ok(sw.evaluate("()=>told.length") == 0, "уведомления не разрешены: тихо")
        ok(sw.evaluate("async()=>{perm='granted';await tellUnsent(false,50);return told}") == ["Есть неотправленные записи о питомцах|unsent"], "приложение закрыто, записи ждут: уведомление")
        p = ctx.new_page()
        p.goto(url)
        expect(p.locator("#net-chip")).to_contain_text("отправлю позже: 2")
        p.bring_to_front()
        ok(sw.evaluate("async()=>{told=[];try{await tellUnsent(false,50);return 'тихо'}catch(e){return told.length?'уведомление':'позже'}}") == "позже", "приложение открыто: без уведомления, спросим позже")

        SEEN.clear()
        base, _ = up(Base, bp)
        site, _ = up(functools.partial(Site, directory=DOCS), sp)
        expect(p.locator("#net-chip")).to_have_count(0, timeout=60000)
        p.wait_for_timeout(1500)
        got = [r for r in DB["p_weights"] if r["kg"] == 4.6]
        ok(len(got) == 1 and len(DB["task_log"]) == 1 and DB["tasks"][0]["done_on"] == day, "серверы включены: само отправилось, по одному разу")
        ok(not any(k == "Bearer " + KEY for _, _, k in SEEN), "в базу ходили только после обновления входа")
        ok(sw.evaluate("async()=>{told=[];await tellUnsent(false,50);return told.length}") == 0 and asked(p) == "", "всё отправлено: не просит и не напоминает")
        # связь есть, но запись ещё в пути, а приложение уже закрывают
        p.route(Site.base + "/**", lambda r: r.continue_() if r.request.method in ("GET", "HEAD", "OPTIONS") else None)
        p.click('.tabs [data-tab="weight"]')
        p.click("[data-act=newweight]")
        p.fill("#wk", "4,7")
        p.click("#wsave")
        p.wait_for_timeout(300)
        ok(asked(p) == "unsent", "связь есть, запись не успела уйти: попросило напомнить")

        HANG.set()
        p.close()
        p = ctx.new_page()
        p.on("pageerror", lambda e: crash.append(str(e)))
        t = time.time()
        p.goto(url)
        expect(p.locator("#net-chip")).to_contain_text("Нет связи")
        expect(p.locator("#main .row").or_(p.locator("header")).first).to_be_visible()
        ok(time.time() - t < 14, f"связь есть, но не отвечает: открылось за {time.time() - t:.1f} с")
        ok(not crash, "без сбоев" + (": " + "; ".join(crash) if crash else ""))
        br.close()
    os._exit(0)


main()
