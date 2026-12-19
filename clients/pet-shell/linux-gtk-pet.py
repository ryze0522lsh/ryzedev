#!/usr/bin/env python3
"""Zero-dependency Linux GTK3 + WebKit2 floating desktop pet window for Dev Coach."""

import argparse
import json
import os
import signal
import subprocess
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("WebKit2", "4.1")

from gi.repository import Gdk, Gtk, WebKit2  # noqa: E402


def parse_args():
    parser = argparse.ArgumentParser(description="Dev Coach Linux GTK3 floating pet")
    parser.add_argument("--url", default="http://127.0.0.1:4174/pet-shell", help="Pet shell URL")
    parser.add_argument("--hub-url", default="http://127.0.0.1:4174", help="Hub dashboard base URL")
    parser.add_argument("--pid-file", default="", help="Optional PID file path")
    parser.add_argument("--width", type=int, default=360)
    parser.add_argument("--height", type=int, default=480)
    return parser.parse_args()


def write_pid(pid_file):
    if not pid_file:
        return
    try:
        os.makedirs(os.path.dirname(os.path.abspath(pid_file)), exist_ok=True)
        with open(pid_file, "w", encoding="utf-8") as f:
            f.write(f"{os.getpid()}\n")
    except Exception:
        pass


def remove_pid(pid_file):
    if not pid_file:
        return
    try:
        if os.path.exists(pid_file):
            with open(pid_file, "r", encoding="utf-8") as f:
                content = f.read().strip()
            if content == str(os.getpid()):
                os.remove(pid_file)
    except Exception:
        pass


def open_external(url):
    try:
        subprocess.Popen(
            ["xdg-open", url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except Exception:
        pass


def position_bottom_right(win, width, height, margin=24):
    try:
        display = Gdk.Display.get_default()
        if not display:
            return
        monitor = display.get_primary_monitor() or display.get_monitor(0)
        if not monitor:
            return
        geo = monitor.get_workarea() if hasattr(monitor, "get_workarea") else monitor.get_geometry()
        x = max(geo.x, geo.x + geo.width - width - margin)
        y = max(geo.y, geo.y + geo.height - height - margin)
        win.move(x, y)
    except Exception:
        pass


def main():
    args = parse_args()
    write_pid(args.pid_file)

    win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    win.set_title("Dev Coach Pet")
    win.set_decorated(False)
    win.set_keep_above(True)
    win.set_skip_taskbar_hint(False)
    win.set_app_paintable(True)
    win.set_resizable(True)
    win.set_default_size(args.width, args.height)

    screen = win.get_screen()
    visual = screen.get_rgba_visual() if screen else None
    if visual and screen.is_composited():
        win.set_visual(visual)

    ucm = WebKit2.UserContentManager()
    webview = WebKit2.WebView.new_with_user_content_manager(ucm)
    webview.set_background_color(Gdk.RGBA(0, 0, 0, 0))
    settings = webview.get_settings()
    settings.set_enable_javascript(True)
    settings.set_enable_developer_extras(False)

    def on_message(_ucm, js_result):
        try:
            raw = js_result.get_js_value().to_json(0)
            payload = json.loads(raw)
        except Exception:
            return
        action = payload.get("action")
        if action == "drag":
            try:
                seat = Gdk.Display.get_default().get_default_seat()
                pointer = seat.get_pointer()
                _, root_x, root_y = pointer.get_position()
                win.begin_move_drag(1, int(root_x), int(root_y), Gtk.get_current_event_time())
            except Exception:
                pass
        elif action == "resize":
            w = max(96, min(640, int(payload.get("width", args.width))))
            h = max(96, min(800, int(payload.get("height", args.height))))
            win.resize(w, h)
        elif action == "open-board":
            target = str(payload.get("url") or f"{args.hub_url.rstrip('/')}/")
            open_external(target)
        elif action == "close":
            Gtk.main_quit()

    ucm.connect("script-message-received::dcShell", on_message)
    ucm.register_script_message_handler("dcShell")

    def on_decide_policy(_view, decision, decision_type):
        if decision_type == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
            nav = decision.get_navigation_action()
            req = nav.get_request() if nav else None
            uri = req.get_uri() if req else ""
            if uri.startswith(("http://", "https://")):
                open_external(uri)
            decision.ignore()
            return True
        return False

    webview.connect("decide-policy", on_decide_policy)
    win.add(webview)
    win.connect("destroy", Gtk.main_quit)

    def handle_sig(_signum, _frame):
        Gtk.main_quit()

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    position_bottom_right(win, args.width, args.height)
    webview.load_uri(args.url)
    win.show_all()

    try:
        Gtk.main()
    finally:
        remove_pid(args.pid_file)


if __name__ == "__main__":
    main()
