"""A fake Antigravity language server for the browser tests: the Connect/JSON endpoint FolioPier talks to (lib/antigravity-rpc.mjs).
It lists the conversations it was given (all with one status), records every SendUserCascadeMessage body, and checks the token the
fixtures' hub file carries. Everything is invented; no real Antigravity is involved."""
import datetime
import http.server
import json
import threading
import time

TOKEN = 'fixture-token'
IDLE, RUNNING = 'CASCADE_RUN_STATUS_IDLE', 'CASCADE_RUN_STATUS_RUNNING'


class FakeAgy:
    def __init__(self):
        self.ids = set()
        self.status = IDLE
        self.sends = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers.get('content-length') or 0))
                method = self.path.rsplit('/', 1)[-1]
                if self.headers.get('x-codeium-csrf-token') != TOKEN:
                    return self.reply(403, {})
                if method == 'GetAllCascadeTrajectories':
                    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
                    return self.reply(200, {'trajectorySummaries': {i: {'summary': 'demo', 'stepCount': 3, 'trajectoryId': 'e1b05a93-6d2c-4f78-9c41-8a7e3b5d0f26', 'status': outer.status, 'lastModifiedTime': now} for i in outer.ids}})
                if method == 'SendUserCascadeMessage':
                    outer.sends.append(json.loads(body or b'{}'))
                    return self.reply(200, {})
                return self.reply(404, {})

            def reply(self, status, payload):
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def wait_for_send(self, count=1, seconds=10):
        end = time.time() + seconds
        while len(self.sends) < count and time.time() < end:
            time.sleep(0.05)
        return self.sends


def wait_until_reachable(home, seconds=20):
    """The FolioPier server's watcher writes state/antigravity-rpc.json every round; wait for a good one (the sessions list only
    offers sending once the interface has answered)."""
    end = time.time() + seconds
    while time.time() < end:
        try:
            state = json.loads((home / 'state' / 'antigravity-rpc.json').read_text())
            if state.get('ok') is True and time.time() - datetime.datetime.fromisoformat(state['at'].replace('Z', '+00:00')).timestamp() < 8:
                return True
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.2)
    return False
