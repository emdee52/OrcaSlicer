#!/usr/bin/env python3
"""Write static/group_icons.json from the app's Tab.cpp.

StaticLine draws resources/images/<icon>.svg before every settings group title, and
add_options_page gives each settings page its own icon. The MCP reports groups as
"Page > Group" without that name, so this map is what lets the web client show the same
icons. Re-run it after an upstream merge that adds or renames a group; a missing entry
only means that group renders without an icon.

    python tools/webhost/gen_group_icons.py
"""

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src" / "slic3r" / "GUI" / "Tab.cpp"
OUT = Path(__file__).resolve().parent / "static" / "group_icons.json"

PAGE = re.compile(r'add_options_page\(L\("([^"]+)"\),\s*"([^"]+)"')
GROUP = re.compile(r'new_optgroup\(L\("([^"]+)"\),\s*L"([^"]+)"')


def main():
    pages, groups, bare = {}, {}, {}
    order = {}
    images = ROOT / "resources" / "images"

    def exists(icon):
        return icon and icon != "empty" and (images / (icon + ".svg")).is_file()

    page = None
    for line in SRC.read_text(encoding="utf-8", errors="replace").splitlines():
        m = PAGE.search(line)
        if m:
            title, icon = m.group(1), m.group(2)
            if exists(icon):
                pages[title] = icon
            page = title
            order.setdefault(page, [])
            continue
        m = GROUP.search(line)
        if m:
            title, icon = m.group(1), m.group(2)
            if page:
                seq = order.setdefault(page, [])
                if title not in seq:
                    seq.append(title)
            if not exists(icon):
                continue
            groups["%s > %s" % (page, title)] = icon
            bare.setdefault(title, icon)

    OUT.write_text(json.dumps({"pages": pages, "groups": groups, "bare": bare, "order": order},
                              indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print("wrote %s: %d pages, %d groups, %d bare, %d pages with order"
          % (OUT, len(pages), len(groups), len(bare), len(order)))


if __name__ == "__main__":
    main()
