#!/usr/bin/env python3
import argparse
import json
import os
import re
import subprocess
import time
from datetime import datetime

import ApplicationServices as AS


WINDOWS = "AXWindows"
VISIBLE_CHILDREN = "AXVisibleChildren"
CHILDREN_IN_NAV = "AXChildrenInNavigationOrder"
MANUAL_ACCESS = "AXManualAccessibility"
ENHANCED_UI = "AXEnhancedUserInterface"

TEXT_ATTRS = [
    ("title", AS.kAXTitleAttribute),
    ("description", AS.kAXDescriptionAttribute),
    ("value", AS.kAXValueAttribute),
    ("help", AS.kAXHelpAttribute),
    ("identifier", AS.kAXIdentifierAttribute),
]

DATE_RE = re.compile(r"(20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}(?:日)?)")


def now_stamp():
    return datetime.now().strftime("%Y-%m-%d_%H-%M-%S")


def normalize_text(value):
    if value is None:
        return ""
    return " ".join(str(value).split()).strip()


def run_cmd(cmd):
    return subprocess.check_output(cmd, shell=True, text=True).strip()


def run_osascript(script, argv=None):
    args = ["osascript", "-"]
    if argv:
        args.extend(argv)
    p = subprocess.run(
        args,
        input=script,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    return p.returncode, normalize_text(p.stdout), normalize_text(p.stderr)


def get_wechat_pid():
    out = run_cmd("pgrep -x WeChat | head -n 1 || true")
    return int(out) if out else 0


def activate_wechat(bundle_id):
    subprocess.run(
        ["osascript", "-e", f'tell application id "{bundle_id}" to activate'],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def trigger_search_via_keyboard(bundle_id, keyword, focus_delay_ms, input_delay_ms, result_delay_ms, open_result):
    script = """
on run argv
  set bundleId to item 1 of argv
  set keyword to item 2 of argv
  set focusDelaySec to (item 3 of argv) as number
  set inputDelaySec to (item 4 of argv) as number
  set resultDelaySec to (item 5 of argv) as number
  set shouldOpenResult to item 6 of argv

  tell application id bundleId to activate
  delay focusDelaySec

  tell application "System Events"
    keystroke "f" using {command down}
    delay 0.2
    keystroke "a" using {command down}
    key code 51
    keystroke keyword
    delay inputDelaySec
    if shouldOpenResult is "1" then
      key code 36
      delay resultDelaySec
    end if
  end tell
end run
"""
    return run_osascript(
        script,
        [
            bundle_id,
            keyword,
            str(max(0, focus_delay_ms) / 1000.0),
            str(max(0, input_delay_ms) / 1000.0),
            str(max(0, result_delay_ms) / 1000.0),
            "1" if open_result else "0",
        ],
    )


def ax_get(element, attr):
    try:
        err, value = AS.AXUIElementCopyAttributeValue(element, attr, None)
        if err == 0:
            return value
        return None
    except Exception:
        return None


def ax_set(element, attr, value):
    try:
        err = AS.AXUIElementSetAttributeValue(element, attr, value)
        return err == 0, int(err)
    except Exception:
        return False, -1


def safe_len(value):
    try:
        return len(value)
    except Exception:
        return 0


def enable_accessibility_modes(app, window=None):
    ops = []
    for attr in [MANUAL_ACCESS, ENHANCED_UI]:
        ok, err = ax_set(app, attr, True)
        ops.append({"target": "app", "attr": attr, "ok": ok, "err": err})
    if window is not None:
        for attr in [MANUAL_ACCESS, ENHANCED_UI]:
            ok, err = ax_set(window, attr, True)
            ops.append({"target": "window", "attr": attr, "ok": ok, "err": err})
    return ops


def get_window_list(app):
    focused = ax_get(app, AS.kAXFocusedWindowAttribute)
    main = ax_get(app, AS.kAXMainWindowAttribute)
    all_windows = ax_get(app, WINDOWS)
    ordered = []
    for w in [focused, main]:
        if w is not None:
            ordered.append(w)
    if all_windows is not None:
        try:
            for w in all_windows:
                ordered.append(w)
        except Exception:
            pass

    uniq = []
    seen = set()
    for w in ordered:
        k = repr(w)
        if k in seen:
            continue
        seen.add(k)
        uniq.append(w)
    return uniq


def node_snapshot(element, path, depth, window_index, root_type):
    return {
        "rootType": root_type,
        "windowIndex": window_index,
        "path": path,
        "depth": depth,
        "role": normalize_text(ax_get(element, AS.kAXRoleAttribute)),
        "subrole": normalize_text(ax_get(element, AS.kAXSubroleAttribute)),
        "title": normalize_text(ax_get(element, AS.kAXTitleAttribute)),
        "description": normalize_text(ax_get(element, AS.kAXDescriptionAttribute)),
        "value": normalize_text(ax_get(element, AS.kAXValueAttribute)),
        "help": normalize_text(ax_get(element, AS.kAXHelpAttribute)),
        "identifier": normalize_text(ax_get(element, AS.kAXIdentifierAttribute)),
    }


def iter_ax_tree(root, window_index, root_type, max_depth=12, max_nodes=6000):
    queue = [(root, 0, "0")]
    seen = set()
    nodes = []

    child_attrs = [
        AS.kAXChildrenAttribute,
        VISIBLE_CHILDREN,
        CHILDREN_IN_NAV,
        "AXRows",
        "AXColumns",
        "AXCells",
        "AXContents",
    ]

    while queue and len(nodes) < max_nodes:
        element, depth, path = queue.pop(0)
        if element is None:
            continue

        key = repr(element)
        if key in seen:
            continue
        seen.add(key)

        nodes.append(node_snapshot(element, path, depth, window_index, root_type))
        if depth >= max_depth:
            continue

        children = []
        for attr in child_attrs:
            v = ax_get(element, attr)
            if v is None:
                continue
            try:
                for c in v:
                    children.append(c)
            except Exception:
                continue

        dedup = []
        c_seen = set()
        for c in children:
            ck = repr(c)
            if ck in c_seen:
                continue
            c_seen.add(ck)
            dedup.append(c)

        for idx, child in enumerate(dedup):
            queue.append((child, depth + 1, f"{path}.{idx}"))

    return nodes


def score_text(text, keyword, role):
    t = normalize_text(text)
    if not t:
        return 0
    score = 0
    if keyword and keyword.lower() in t.lower():
        score += 5
    if DATE_RE.search(t):
        score += 4
    if 6 <= len(t) <= 90:
        score += 2
    if role in {"AXStaticText", "AXLink", "AXTextField", "AXButton"}:
        score += 1
    if len(t) < 2:
        score -= 2
    return score


def extract_text_records(nodes, keyword, limit=400):
    records = []
    seen = set()
    for n in nodes:
        role = n.get("role", "")
        if role.startswith("AXMenu"):
            continue
        for field, _ in TEXT_ATTRS:
            text = normalize_text(n.get(field, ""))
            if not text:
                continue
            key = (text, role, field)
            if key in seen:
                continue
            seen.add(key)
            records.append(
                {
                    "windowIndex": n.get("windowIndex"),
                    "rootType": n.get("rootType"),
                    "path": n.get("path"),
                    "role": role,
                    "subrole": n.get("subrole", ""),
                    "field": field,
                    "text": text,
                    "score": score_text(text, keyword, role),
                    "hasDate": bool(DATE_RE.search(text)),
                }
            )

    records.sort(key=lambda x: (-x["score"], x["windowIndex"], x["path"]))
    return records[: max(1, limit)]


def extract_article_candidates(text_records):
    allowed_roles = {"AXStaticText", "AXTextField", "AXTextArea", "AXLink", "AXCell", "AXRow", "AXListItem"}
    candidates = []
    seen = set()
    for r in text_records:
        text = r.get("text", "")
        role = r.get("role", "")
        if role not in allowed_roles:
            continue
        if r.get("score", 0) < 6:
            continue
        if len(text) < 6:
            continue
        # Skip obvious chrome/OS controls
        if text in {"微信", "最小化", "全屏", "关闭"}:
            continue
        k = (text, r.get("windowIndex"))
        if k in seen:
            continue
        seen.add(k)
        candidates.append(
            {
                "windowIndex": r.get("windowIndex"),
                "rootType": r.get("rootType"),
                "path": r.get("path"),
                "role": role,
                "text": text,
                "dateHint": DATE_RE.search(text).group(1) if DATE_RE.search(text) else "",
                "score": r.get("score"),
            }
        )
    return candidates


def save_report(output_dir, payload):
    os.makedirs(output_dir, exist_ok=True)
    stamp = now_stamp()
    json_path = os.path.join(output_dir, f"wechat_ax_report_{stamp}.json")
    md_path = os.path.join(output_dir, f"wechat_ax_report_{stamp}.md")

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    lines = [
        "# WeChat AX Search Report",
        "",
        f"- Run Time: {payload.get('runTime', '')}",
        f"- Trusted: {payload.get('trusted', False)}",
        f"- PID: {payload.get('pid', 0)}",
        f"- Trigger Search: {payload.get('searchTrigger', {}).get('status', '')}",
        f"- Trigger Error: {payload.get('searchTrigger', {}).get('error', '') or 'N/A'}",
        f"- Window Count: {len(payload.get('windows', []))}",
        f"- Node Count: {payload.get('nodeCount', 0)}",
        f"- Text Record Count: {len(payload.get('textRecords', []))}",
        f"- Candidate Count: {len(payload.get('articleCandidates', []))}",
        f"- Embedded Readable: {payload.get('capability', {}).get('embeddedReadable', False)}",
        f"- Capability Verdict: {payload.get('capability', {}).get('verdict', '')}",
        "",
        "## Windows",
        "",
    ]

    for w in payload.get("windows", []):
        lines.append(
            f"- idx={w.get('index')} title={w.get('title')} role={w.get('role')} subrole={w.get('subrole')}"
        )

    lines.extend(["", "## Top Candidates", ""])
    for c in payload.get("articleCandidates", [])[:80]:
        lines.append(
            f"- [{c.get('rootType')} w{c.get('windowIndex')}] score={c.get('score')} role={c.get('role')} date={c.get('dateHint') or '-'} text={c.get('text')}"
        )

    lines.extend(["", "## Top Text Records", ""])
    for r in payload.get("textRecords", [])[:120]:
        lines.append(
            f"- [{r.get('rootType')} w{r.get('windowIndex')}] score={r.get('score')} {r.get('role')}.{r.get('field')} path={r.get('path')} text={r.get('text')}"
        )

    with open(md_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    return json_path, md_path


def parse_args():
    parser = argparse.ArgumentParser(description="Use macOS Accessibility API to drive and read WeChat search")
    parser.add_argument("--keyword", default="PaperWeekly", help="keyword to input")
    parser.add_argument("--bundle-id", default="com.tencent.xinWeChat", help="WeChat bundle id")
    parser.add_argument("--output-dir", default="./output", help="output dir")
    parser.add_argument("--max-depth", type=int, default=12, help="AX tree max depth")
    parser.add_argument("--max-nodes", type=int, default=6000, help="AX tree max nodes")
    parser.add_argument("--prompt-trust", action="store_true", help="prompt accessibility trust dialog")
    parser.add_argument("--extract-limit", type=int, default=500, help="max text records to keep")
    parser.add_argument("--focus-delay-ms", type=int, default=1200, help="focus delay before input")
    parser.add_argument("--input-delay-ms", type=int, default=500, help="delay after typing keyword")
    parser.add_argument("--result-delay-ms", type=int, default=1500, help="delay after pressing enter")
    parser.add_argument("--no-trigger-search", action="store_true", help="only inspect AX tree without typing")
    parser.add_argument("--no-open-result", action="store_true", help="type only, do not press enter")
    parser.add_argument("--wait-after-search-ms", type=int, default=1200, help="wait after search")
    parser.add_argument("--include-app-root", action="store_true", help="also scan app root for diagnostics")
    return parser.parse_args()


def main():
    args = parse_args()
    should_trigger = not args.no_trigger_search
    should_open_result = not args.no_open_result

    trusted = False
    if args.prompt_trust:
        try:
            trusted = bool(AS.AXIsProcessTrustedWithOptions({AS.kAXTrustedCheckOptionPrompt: True}))
        except Exception:
            trusted = bool(AS.AXIsProcessTrusted())
    else:
        try:
            trusted = bool(AS.AXIsProcessTrusted())
        except Exception:
            trusted = False

    activate_wechat(args.bundle_id)
    time.sleep(0.8)

    search_trigger = {"status": "skipped", "error": ""}
    if should_trigger:
        code, _, err = trigger_search_via_keyboard(
            args.bundle_id,
            args.keyword,
            args.focus_delay_ms,
            args.input_delay_ms,
            args.result_delay_ms,
            should_open_result,
        )
        if code == 0:
            search_trigger["status"] = "ok"
        else:
            search_trigger["status"] = "failed"
            search_trigger["error"] = err or f"osascript_exit_{code}"
        time.sleep(max(0, args.wait_after_search_ms) / 1000.0)

    pid = get_wechat_pid()
    if not pid:
        raise RuntimeError("WeChat process not found.")

    app = AS.AXUIElementCreateApplication(pid)
    focused = ax_get(app, AS.kAXFocusedWindowAttribute) or ax_get(app, AS.kAXMainWindowAttribute)
    mode_ops = enable_accessibility_modes(app, focused)

    # Let the app rebuild AX tree after enabling manual/enhanced mode
    time.sleep(0.6)

    windows = get_window_list(app)
    if not windows:
        raise RuntimeError("Cannot access WeChat windows via Accessibility API.")

    win_meta = []
    all_nodes = []
    max_nodes_per_window = max(200, int(args.max_nodes / max(1, safe_len(windows))))
    for idx, w in enumerate(windows):
        title = normalize_text(ax_get(w, AS.kAXTitleAttribute))
        role = normalize_text(ax_get(w, AS.kAXRoleAttribute))
        subrole = normalize_text(ax_get(w, AS.kAXSubroleAttribute))
        win_meta.append({"index": idx, "title": title, "role": role, "subrole": subrole})
        nodes = iter_ax_tree(
            w,
            window_index=idx,
            root_type="window",
            max_depth=max(2, args.max_depth),
            max_nodes=max(200, max_nodes_per_window),
        )
        all_nodes.extend(nodes)

    if args.include_app_root:
        all_nodes.extend(
            iter_ax_tree(
                app,
                window_index=-1,
                root_type="app",
                max_depth=min(8, max(3, args.max_depth)),
                max_nodes=2500,
            )
        )

    text_records = extract_text_records(all_nodes, args.keyword, limit=max(50, args.extract_limit))
    candidates = extract_article_candidates(text_records)

    readable_roles = {"AXStaticText", "AXTextField", "AXTextArea", "AXLink", "AXCell", "AXRow", "AXListItem"}
    meaningful_texts = [
        r
        for r in text_records
        if r.get("role") in readable_roles
        if len(r.get("text", "")) >= 6
        and r.get("text") not in {"微信", args.keyword}
        and not (r.get("role") == "AXWindow" and r.get("field") == "title")
    ]
    embedded_readable = len(meaningful_texts) > 0
    capability = {
        "embeddedReadable": embedded_readable,
        "meaningfulTextCount": len(meaningful_texts),
        "verdict": "ok" if embedded_readable else "embedded_webview_not_exposed_via_ax",
    }

    payload = {
        "runTime": datetime.utcnow().isoformat() + "Z",
        "trusted": trusted,
        "pid": pid,
        "keyword": args.keyword,
        "searchTrigger": search_trigger,
        "accessibilityModeOps": mode_ops,
        "windows": win_meta,
        "nodeCount": len(all_nodes),
        "capability": capability,
        "textRecords": text_records,
        "articleCandidates": candidates,
        "nodesPreview": all_nodes[:300],
    }

    json_path, md_path = save_report(args.output_dir, payload)
    print("AX_RUN_DONE")
    print(f"PID={pid}")
    print(f"WINDOW_COUNT={len(win_meta)}")
    print(f"NODE_COUNT={len(all_nodes)}")
    print(f"TEXT_RECORD_COUNT={len(text_records)}")
    print(f"CANDIDATE_COUNT={len(candidates)}")
    print(f"TRIGGER_STATUS={search_trigger.get('status')}")
    print(f"JSON={json_path}")
    print(f"MD={md_path}")


if __name__ == "__main__":
    main()
