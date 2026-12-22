"""Small, dependency-free Visio drawing writer. Page input uses top-left pixel coordinates."""
import math
import re
import unicodedata
import xml.etree.ElementTree as ET
from io import BytesIO
from posixpath import normpath, join
from zipfile import ZipFile, ZIP_DEFLATED

V = "http://schemas.microsoft.com/office/visio/2012/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
TYPE = "http://schemas.microsoft.com/visio/2010/relationships/"
DPI = 96


def cell(parent, name, value, formula=None):
    attrs = dict(N=name, V=str(value))
    if formula:
        attrs["F"] = formula
    ET.SubElement(parent, "Cell", attrs)


def cells(parent, **values):
    for name, value in values.items():
        cell(parent, name, value)


def layout(nodes):
    # Preserve explicit positions. Widen long labels, then clear collisions downwards.
    for i, n in enumerate(nodes):
        label = str(n.get("text", ""))
        lines = label.splitlines() or [""]
        width = max(sum(14 if unicodedata.east_asian_width(c) in "WF" else 8
                        for c in line) for line in lines)
        n["w"] = max(float(n.get("w", 128)), min(360, width + 32))
        n["h"] = max(float(n.get("h", 54)), 24 + 20 * len(lines) *
                     max(1, math.ceil(width / (n["w"] - 24))))
        n["x"] = float(n.get("x", 48))
        n["y"] = float(n.get("y", 48 + i * 112))
        if not all(math.isfinite(n[k]) for k in ("x", "y", "w", "h")):
            raise ValueError("坐标无效")
        if n.get("container"):
            continue
        for p in sorted(nodes[:i], key=lambda a: a["y"]):
            if p.get("container"):
                continue
            if (n["x"] < p["x"] + p["w"] + 12 and p["x"] < n["x"] + n["w"] + 12
                    and n["y"] < p["y"] + p["h"] + 12 and p["y"] < n["y"] + n["h"] + 12):
                n["y"] = p["y"] + p["h"] + 36
    for axis in ("x", "y"):
        offset = max(0, 40 - min(n[axis] for n in nodes))
        for n in nodes:
            n[axis] += offset
    return tuple((max(n[a] + n[b] for n in nodes) + 48) / DPI for a, b in ("xw", "yh"))


def geometry(shape, points, line=False):
    geo = ET.SubElement(shape, "Section", N="Geometry", IX="0")
    cells(geo, NoFill=int(line), NoLine=0)
    for i, (x, y) in enumerate(points, 1):
        row = ET.SubElement(geo, "Row", T="RelMoveTo" if i == 1 else "RelLineTo", IX=str(i))
        cells(row, X=x, Y=y)


def shape(parent, index, item, line=False):
    obj = ET.SubElement(parent, "Shape", ID=str(index), Type="Shape")
    color = item.get("stroke", "#38516B")
    cells(obj, LinePattern=2 if item.get("dashed") else 1, LineColor=color, LineWeight=0.014,
          FillPattern=int(not line and item.get("fill") != "none"),
          FillForegnd=item.get("fill", "#EAF3FB") if item.get("fill") != "none" else "#FFFFFF")
    return obj


def label(obj, item):
    if not item.get("text"):
        return
    char = ET.SubElement(obj, "Section", N="Character")
    cells(ET.SubElement(char, "Row", IX="0"), Size=11/72, Color=item.get("color", "#152C42"))
    para = ET.SubElement(obj, "Section", N="Paragraph")
    cells(ET.SubElement(para, "Row", IX="0"), HorzAlign=1)
    ET.SubElement(obj, "Text").text = str(item["text"])


def draw_node(parent, i, n, height):
    obj = shape(parent, i, n)
    w, h = n["w"]/DPI, n["h"]/DPI
    n["center"] = (n["x"]/DPI + w/2, height - n["y"]/DPI - h/2)
    x, y = n["center"]
    cells(obj, PinX=x, PinY=y, Width=w, Height=h, Angle=0, VerticalAlign=0 if n.get("container") else 1)
    cell(obj, "LocPinX", w/2, "Width*0.5")
    cell(obj, "LocPinY", h/2, "Height*0.5")
    kind = n.get("kind", "rect")
    if kind == "ellipse":
        section = ET.SubElement(obj, "Section", N="Geometry", IX="0")
        row = ET.SubElement(section, "Row", T="Ellipse", IX="1")
        for k, v, f in zip("XYABCD", (w/2, h/2, w, h/2, w/2, h),
                           ("Width/2", "Height/2", "Width", "Height/2", "Width/2", "Height")):
            cell(row, k, v, f)
    elif kind == "diamond":
        geometry(obj, [(0, .5), (.5, 1), (1, .5), (.5, 0), (0, .5)])
    elif kind in ("rect", "round"):
        if kind == "round":
            cells(obj, Rounding=.15)
        geometry(obj, [(0, 0), (1, 0), (1, 1), (0, 1), (0, 0)])
    else:
        raise ValueError(f"请确认图形 {kind} 的表示方式")
    section = ET.SubElement(obj, "Section", N="Connection")
    for j, (a, b) in enumerate([(0, .5), (1, .5), (.5, 0), (.5, 1)]):
        row = ET.SubElement(section, "Row", IX=str(j), T="Connection")
        cell(row, "X", a*w, f"Width*{a}")
        cell(row, "Y", b*h, f"Height*{b}")
        cells(row, DirX=2*a-1, DirY=2*b-1, Type=0)
    label(obj, n)


def connector(parent, links, i, edge, lookup):
    aid, a = lookup[edge["from"]]
    bid, b = lookup[edge["to"]]
    ax, ay = a["center"]
    bx, by = b["center"]
    if aid == bid:
        raise ValueError("自环需确认折点后拆成分段")
    horizontal = abs(bx-ax) > abs(by-ay)
    side = (1 if bx > ax else 0) if horizontal else (3 if by > ay else 2)
    obj = shape(parent, i, edge, True)
    ends = []
    for prefix, part, target, node, j in [
            ("Begin", "9", aid, a, side), ("End", "12", bid, b, side ^ 1)]:
        x, y = node["center"]
        x += (-1, 1, 0, 0)[j] * node["w"] / (2*DPI)
        y += (0, 0, -1, 1)[j] * node["h"] / (2*DPI)
        ends.append((x, y))
        cell(obj, prefix+"X", x, f"PAR(PNT(Sheet.{target}!Connections.X{j+1},Sheet.{target}!Connections.Y{j+1}))")
        cell(obj, prefix+"Y", y, "No Formula")
        ET.SubElement(links, "Connect", FromSheet=str(i), FromCell=prefix+"X", FromPart=part,
                      ToSheet=str(target), ToCell=f"Connections.X{j+1}", ToPart=str(100+j))
    (x, y), (u, v) = ends
    cell(obj, "PinX", (x+u)/2, "(BeginX+EndX)*0.5")
    cell(obj, "PinY", (y+v)/2, "(BeginY+EndY)*0.5")
    cell(obj, "Width", u-x, "EndX-BeginX")
    cell(obj, "Height", v-y, "EndY-BeginY")
    cell(obj, "LocPinX", (u-x)/2, "Width*0.5")
    cell(obj, "LocPinY", (v-y)/2, "Height*0.5")
    cells(obj, Angle=0, ObjType=2, EndArrow=4 if edge.get("arrow", True) else 0,
          BeginArrow=4 if edge.get("reverse") else 0)
    if edge.get("text"):
        cells(obj, TxtWidth=1.6, TxtHeight=.32, TxtLocPinX=.8, TxtLocPinY=.16, TextBkgnd="#FFFFFF")
    bend = [(.5, 0), (.5, 1)] if horizontal else [(0, .5), (1, .5)]
    geometry(obj, [(0, 0)] + (bend if x != u and y != v else []) + [(1, 1)], True)
    label(obj, edge)


def validate(data, pages):
    """Resolve each package relationship, then compare text and glue to source IDs."""
    with ZipFile(BytesIO(data)) as archive:
        parts = {path: ET.fromstring(archive.read(path)) for path in archive.namelist()}

    def follow(path, rid, kind):
        folder, _, name = path.rpartition("/")
        rels = parts[join(folder, "_rels", name + ".rels")]
        rel = rels.find(f"{{{REL}}}Relationship[@Id='{rid}']")
        if rel is None or rel.get("Type") != TYPE + kind:
            raise ValueError(f"无效的文件关系 {path} {rid}")
        target = normpath(join(folder, rel.attrib["Target"]))
        if target not in parts:
            raise ValueError(f"缺失部件 {target}")
        return target

    document = follow("", "rId1", "document")
    index = follow(document, "rId1", "pages")
    if len(parts[index]) != len(pages):
        raise ValueError("页面数不匹配")
    for page, model in zip(parts[index], pages):
        rid = page.find(f"{{{V}}}Rel").attrib[f"{{{R}}}id"]
        root = parts[follow(index, rid, "page")]
        shapes = root.findall(f"{{{V}}}Shapes/{{{V}}}Shape")
        nodes, edges = model["nodes"], model.get("edges", [])
        if len(shapes) != len(nodes) + len(edges):
            raise ValueError("形状数不匹配")
        for i, (obj, item) in enumerate(zip(shapes, nodes+edges), 1):
            if obj.get("ID") != str(i) or obj.findtext(f"{{{V}}}Text", "") != item.get("text", ""):
                raise ValueError(f"形状 {i} 编号或文字不匹配")
        ids = {n["id"]: str(i) for i,n in enumerate(nodes, 1)}
        expected = [(str(i), cell_name, ids[e[key]]) for i,e in enumerate(edges, len(nodes)+1)
                    for key,cell_name in (("from","BeginX"), ("to","EndX"))]
        actual = [(c.get("FromSheet"), c.get("FromCell"), c.get("ToSheet"))
                  for c in root.findall(f"{{{V}}}Connects/{{{V}}}Connect")]
        if actual != expected:
            raise ValueError("连接端点不匹配")


def drawing(pages):
    doc = ET.Element("VisioDocument", xmlns=V)
    index = ET.Element("Pages", xmlns=V, **{"xmlns:r": R})
    parts = {"visio/document.xml": doc, "visio/pages/pages.xml": index}
    types = ET.Element("Types", xmlns="http://schemas.openxmlformats.org/package/2006/content-types")
    parts["[Content_Types].xml"] = types
    ET.SubElement(types, "Default", Extension="rels", ContentType="application/vnd.openxmlformats-package.relationships+xml")
    for path, kind in [("document", "drawing.main"), ("pages/pages", "pages")]:
        ET.SubElement(types, "Override", PartName="/visio/"+path+".xml", ContentType="application/vnd.ms-visio."+kind+"+xml")

    def relation(path, kind, target, i=1):
        root = parts.setdefault(path, ET.Element("Relationships", xmlns=REL))
        ET.SubElement(root, "Relationship", Id=f"rId{i}", Type=TYPE+kind, Target=target)

    relation("_rels/.rels", "document", "visio/document.xml")
    relation("visio/_rels/document.xml.rels", "pages", "pages/pages.xml")
    if not pages:
        raise ValueError("没有页面")
    for i, data in enumerate(pages, 1):
        nodes = data["nodes"]
        if not nodes or data.get("questions"):
            raise ValueError(str(data.get("questions") or "缺少图形"))
        width, height = layout(nodes)
        title = re.sub(r'[\\/:*?"<>|]', "_", data.get("name") or "图")[:64]
        page = ET.SubElement(index, "Page", ID=str(i-1), Name=f"{i} {title}", NameU=f"Page-{i}")
        cells(ET.SubElement(page, "PageSheet"), PageWidth=width, PageHeight=height, PageScale=1, DrawingScale=1)
        ET.SubElement(page, "Rel", **{"r:id": f"rId{i}"})
        filename = f"page{i}.xml"
        relation("visio/pages/_rels/pages.xml.rels", "page", filename, i)
        path = "visio/pages/"+filename
        ET.SubElement(types, "Override", PartName="/"+path, ContentType="application/vnd.ms-visio.page+xml")
        root = parts[path] = ET.Element("PageContents", xmlns=V)
        shapes = ET.SubElement(root, "Shapes")
        links = ET.SubElement(root, "Connects")
        lookup = {}
        for j, node in enumerate(nodes, 1):
            if node["id"] in lookup:
                raise ValueError(f"重复节点 {node['id']}")
            lookup[node["id"]] = (j, node)
            draw_node(shapes, j, node, height)
        for j, edge in enumerate(data.get("edges", []), len(nodes)+1):
            connector(shapes, links, j, edge, lookup)
        if not len(links):
            root.remove(links)
    out = BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        for path, root in parts.items():
            z.writestr(path, ET.tostring(root, encoding="utf-8", xml_declaration=True))
    data = out.getvalue()
    validate(data, pages)
    return data
