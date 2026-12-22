"""Parse common diagrams locally. Hand ambiguous or visual inputs to the calling skill."""
import argparse
import base64
import html
import json
from pathlib import Path
import re
from urllib.parse import unquote
import xml.etree.ElementTree as ET
import zlib

from vsdx import drawing

FORMATS = {".md", ".markdown", ".mmd", ".mermaid", ".puml", ".plantuml", ".drawio",
           ".xml", ".svg", ".png", ".jpg", ".jpeg", ".webp"}


def graph(text):
    nodes, edges = {}, []
    direction = "TB"
    sequence = False
    for raw in re.split(r"[;\n]", text):
        line = raw.strip()
        if not line or line.startswith(("%%", "'", "@startuml", "@enduml")):
            continue
        header = re.fullmatch(r"(?:graph|flowchart)\s+(LR|RL|TD|TB|BT)", line)
        if header:
            direction = header[1]
            continue
        if line == "sequenceDiagram":
            sequence = True
            continue
        if re.match(r"(?:actor|participant)\s+\w+$", line):
            sequence = True
            key = line.split()[1]
            nodes.setdefault(key, dict(id=key, text=key))
            continue
        message = re.fullmatch(r"(\w+)\s*(-+>>?)\s*(\w+)\s*:\s*(.+)", line)
        if message:
            sequence = True
            a, arrow, b, caption = message.groups()
            for key in (a, b):
                nodes.setdefault(key, dict(id=key, text=key))
            edges.append({"from": a, "to": b, "text": caption, "dashed": arrow.startswith("--")})
            continue
        parts = re.split(r"(\s*(?:-->|---|->|-\.->)(?:\|[^|]*\|)?\s*)", line)
        previous = None
        for i in range(0, len(parts), 2):
            match = re.fullmatch(r'(\w+)(?:\[([^\[\]]+)\]|\{([^{}]+)\}|\(([^()]+)\)|\(\(([^()]+)\)\))?', parts[i].strip())
            if not match or match[1] in ("end", "subgraph", "else", "alt", "loop", "opt"):
                raise ValueError("请按源码核对并转写 "+line)
            key, rect, diamond, rounded, ellipse = match.groups()
            item = nodes.setdefault(key, dict(id=key, text=key))
            if rect or diamond or rounded or ellipse:
                item.update(text=(rect or diamond or rounded or ellipse).strip('"'),
                            kind="diamond" if diamond else "round" if rounded else "ellipse" if ellipse else "rect")
            if previous:
                tokens = parts[i-1].strip().split("|")
                edges.append({"from": previous, "to": key, "arrow": tokens[0] != "---",
                              "dashed": tokens[0] == "-.->", "text": tokens[1] if len(tokens)>1 else ""})
            previous = key
    if not nodes:
        raise ValueError("未识别节点")
    if sequence:
        return timeline(nodes, edges)
    # Rank acyclic components, preserving source order inside each rank.
    incoming = {k: set() for k in nodes}
    for edge in edges:
        incoming[edge["to"]].add(edge["from"])
    remaining = list(nodes)
    levels = []
    while remaining:
        level = [k for k in remaining if incoming[k].isdisjoint(remaining)] or remaining[:1]
        levels.append(level)
        remaining = [k for k in remaining if k not in level]
    if direction in ("BT", "RL"):
        levels.reverse()
    for row, keys in enumerate(levels):
        for col, key in enumerate(keys):
            x, y = (row, col) if direction in ("LR", "RL") else (col, row)
            nodes[key].update(x=48+x*280, y=48+y*160)
    return dict(nodes=list(nodes.values()), edges=edges)


def timeline(actors, messages):
    nodes, edges = [], []
    for i, (key, actor) in enumerate(actors.items()):
        x = 48 + 320*i
        actor.update(x=x, y=36)
        nodes.append(actor)
        prev = key
        for j in range(len(messages)+1):
            anchor = f"{key}:{j}"
            nodes.append(dict(id=anchor, text="", x=x+48, y=140+88*j, w=32, h=24,
                              fill="none", stroke="#FFFFFF"))
            edges.append({"from": prev, "to": anchor, "dashed": True, "arrow": False})
            prev = anchor
    for j, msg in enumerate(messages):
        edges.append({**msg, "from": f"{msg['from']}:{j}", "to": f"{msg['to']}:{j}"})
    return dict(nodes=nodes, edges=edges)


def drawio(root):
    if root.tag == "diagram":
        if len(root):
            root = root[0]
        else:
            decoder = zlib.decompressobj(-15)
            raw = decoder.decompress(base64.b64decode(root.text), 16*1024*1024)
            if not decoder.eof:
                raise ValueError("请提供未压缩的 Draw.io XML")
            root = ET.fromstring(unquote(raw.decode()))
    if root.tag != "mxGraphModel":
        raise ValueError("需要 Draw.io 图形 XML")
    nodes, edges = [], []
    for obj in root.iter("mxCell"):
        if not (obj.get("vertex") or obj.get("edge")):
            continue
        style = dict(pair.split("=", 1) for pair in obj.get("style", "").split(";") if "=" in pair)
        text = html.unescape(re.sub("<[^>]+>", "", re.sub(r"<br\s*/?>", "\n", obj.get("value", ""))))
        attrs = dict(text=text, dashed=style.get("dashed") == "1")
        for src, dest in [("fillColor","fill"), ("strokeColor","stroke"), ("fontColor","color")]:
            if src in style:
                attrs[dest] = style[src]
        if obj.get("edge"):
            edges.append({"from": obj.attrib["source"], "to": obj.attrib["target"],
                          "arrow": style.get("endArrow") != "none", **attrs})
        else:
            g = obj.find("mxGeometry")
            if g is None or g.get("relative") == "1" or obj.get("parent","1") != "1":
                raise ValueError("请核对嵌套分组和相对位置")
            kind = obj.get("style","").split(";")[0]
            nodes.append(dict(id=obj.attrib["id"], x=g.get("x",0), y=g.get("y",0),
                              w=g.get("width",128), h=g.get("height",54),
                              kind={"ellipse":"ellipse","rhombus":"diamond"}.get(kind,
                                  "round" if style.get("rounded")=="1" else "rect"), **attrs))
    return dict(nodes=nodes, edges=edges)


def svg(root):
    shapes, lines, labels = [], [], []
    for element in root.iter():
        tag = element.tag.split("}")[-1]
        a = element.attrib
        if any(k in a for k in ("transform","style","class")):
            raise ValueError("请结合 SVG 渲染效果核对变换与样式")
        if tag in ("svg", "g"):
            continue
        if tag == "text":
            labels.append((float(a["x"]), float(a["y"]), "".join(element.itertext())))
        elif tag == "line":
            lines.append(a)
        elif tag in ("rect","ellipse","circle"):
            if tag == "rect":
                x, y, w, h = (float(a.get(k,0)) for k in ("x","y","width","height"))
            else:
                w, h = [2*float(a.get(k,a.get("r",0))) for k in ("rx","ry")]
                x, y = float(a["cx"])-w/2, float(a["cy"])-h/2
            shapes.append(dict(id=a.get("id",str(len(shapes))), x=x, y=y, w=w, h=h,
                               kind="rect" if tag=="rect" else "ellipse",
                               fill=a.get("fill","#FFFFFF"), stroke=a.get("stroke","#38516B")))
        else:
            raise ValueError("请按 SVG 核对图元 "+tag)

    def hit(x, y):
        found = [s for s in shapes if s["x"]-2 <= x <= s["x"]+s["w"]+2 and
                 s["y"]-2 <= y <= s["y"]+s["h"]+2]
        if len(found) != 1:
            raise ValueError(f"请确认 ({x},{y}) 所属图形")
        return found[0]

    for x,y,text in labels:
        n = hit(x,y)
        n["text"] = (n.get("text","")+"\n"+text).strip()
    edges = [{"from":hit(float(a["x1"]),float(a["y1"]))["id"],
              "to":hit(float(a["x2"]),float(a["y2"]))["id"],
              "arrow":"marker-end" in a, "stroke":a.get("stroke","#38516B")} for a in lines]
    return dict(nodes=shapes,edges=edges)


def attempt(func, *args):
    try:
        return func(*args)
    except (ValueError, KeyError, TypeError, ET.ParseError, zlib.error, OSError) as e:
        return dict(questions=[str(e)])


def markdown(text, path):
    pages = []
    pattern = r"^(?P<fence>\x60{3,}|~{3,})[ \t]*(\S*)[^\n]*\n(.*?)^(?P=fence)[ \t]*$|!\[([^\]]*)\]\(([^)\n]+)\)"
    for match in re.finditer(pattern, text, re.M|re.S):
        _, lang, code, title, ref = match.groups()
        if ref:
            target = (path.parent / unquote(ref.strip("<>"))).resolve()
            try:
                if not target.is_relative_to(path.parent.resolve()) or target.suffix.lower() not in FORMATS - {".md",".markdown"}:
                    raise ValueError("请核对引用 "+ref)
                pages.extend(read(target))
            except (OSError, ValueError, ET.ParseError) as e:
                pages.append(dict(name=title, questions=[str(e)]))
        elif lang.lower() in ("mermaid","plantuml","puml","mmd"):
            pages.append(attempt(graph, code))
        elif lang.lower() in ("svg","drawio"):
            pages.append(attempt(lambda: svg(ET.fromstring(code)) if lang.lower()=="svg" else drawio(ET.fromstring(code))))
    if not pages:
        raise ValueError("请核对 Markdown 图表、围栏或引用")
    return pages


def read(path):
    ext = path.suffix.lower()
    if not path.is_file():
        raise ValueError(f"源文件不可读 {path}")
    if ext in (".png",".jpg",".jpeg",".webp"):
        return [dict(name=path.stem, questions=["需视觉模型识别原图 "+str(path)])]
    text = path.read_text(encoding="utf-8-sig")
    if ext in (".md",".markdown"):
        return markdown(text,path)
    if ext == ".json":
        return json.loads(text)["pages"]
    if ext not in FORMATS:
        raise ValueError(f"请确认输入类型 {ext}")
    if ext in (".svg",".drawio",".xml"):
        root = ET.fromstring(text)
        if ext == ".svg":
            return [attempt(svg, root)]
        diagrams = root.findall("diagram") if root.tag=="mxfile" else [root]
        return [dict(name=d.get("name"), **attempt(drawio,d)) for d in diagrams]
    return [attempt(graph,text)]


def export(source, folder, split, inspect=False):
    pages = read(source)
    if not pages:
        raise ValueError("缺少图表")
    for i,page in enumerate(pages,1):
        page.setdefault("name", f"{source.stem}-{i}")
    if inspect:
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / (source.name + ".json")
        with target.open("x", encoding="utf-8") as out:
            json.dump({"pages": pages}, out, ensure_ascii=False, indent=2)
        yield {"review": str(target)}
        return
    groups = [[p] for p in pages] if split else [pages]
    for i,group in enumerate(groups,1):
        target = folder / (source.stem + (f"-{i:02}" if split else "") + ".vsdx")
        try:
            pending = [(p.get("name"),p["questions"]) for p in group if p.get("questions")]
            if pending:
                raise ValueError(str(pending))
            data = drawing(group)
            folder.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(data)
            yield {"created":str(target)}
        except (OSError, ValueError, KeyError, TypeError, ET.ParseError) as e:
            yield {"pending":str(target), "reason":str(e)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--split",action="store_true")
    parser.add_argument("--inspect",action="store_true")
    args = parser.parse_args()
    src = args.source
    sources = sorted(p for p in src.rglob("*") if p.is_file() and not p.is_symlink()
                     and p.suffix.lower() in FORMATS) if src.is_dir() else [src]
    if not sources:
        parser.error("没有可转换输入")
    failed = False
    for path in sources:
        dest = args.output / path.relative_to(src).parent if src.is_dir() else args.output
        try:
            results = list(export(path, dest, args.split, args.inspect))
        except (ValueError, OSError, KeyError, TypeError, ET.ParseError) as e:
            results = [{"pending":str(path), "reason":str(e)}]
        for result in results:
            print(json.dumps({"source":str(path),**result},ensure_ascii=False))
            failed |= "pending" in result
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
