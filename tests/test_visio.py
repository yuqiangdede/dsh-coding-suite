"""Run with python -B tests/test_visio.py."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from zipfile import ZipFile

SCRIPT = Path(__file__).resolve().parents[1]/"assets/skills/diagram-to-visio/scripts/convert.py"
FLOW = "flowchart LR\nA[提交] --> B{批准}\nB -->|是| C(完成)\nB -->|否| D[修改]"
SEQ = "@startuml\nclient -> server: request\nserver --> client: response\n@enduml"
BLOCK = "\x60\x60\x60mermaid\n"+FLOW+"\n\x60\x60\x60\n"


class TestVisio(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.dest = self.base/"out"

    def source(self, name, text):
        path = self.base/name
        path.write_text(text, encoding="utf8")
        return path

    def convert(self, src, *options, code=0):
        proc = subprocess.run([sys.executable, "-B", "-X", "utf8", SCRIPT, src, self.dest, *options],
                              capture_output=True, encoding="utf8")
        self.assertEqual(proc.returncode, code, proc.stderr+proc.stdout)
        return [json.loads(line) for line in proc.stdout.splitlines()]

    def test_pages_and_connects(self):
        md = self.source("总体设计.md", BLOCK+"\n"+BLOCK)
        self.convert(md)
        with ZipFile(self.dest/"总体设计.vsdx") as z:
            pages = ET.fromstring(z.read("visio/pages/pages.xml"))
            self.assertEqual(len(pages), 2)
            for i in (1,2):
                root = ET.fromstring(z.read(f"visio/pages/page{i}.xml"))
                shapes = root.findall(".//{*}Shape")
                self.assertEqual(len(shapes), 7)
                self.assertEqual([t.text for t in root.findall(".//{*}Text")],
                                 ["提交","批准","完成","修改","是","否"])
                self.assertEqual([c.get("ToSheet") for c in root.findall(".//{*}Connect")],
                                 ["1","2","2","3","2","4"])
                self.assertIn("Sheet.1!",shapes[4].find("{*}Cell[@N='BeginX']").get("F"))
        self.convert(md, code=1)
        self.assertEqual(len(self.convert(md,"--split")),2)

    def test_sequence(self):
        self.convert(self.source("s.puml", SEQ))
        with ZipFile(self.dest/"s.vsdx") as z:
            root = ET.fromstring(z.read("visio/pages/page1.xml"))
            self.assertEqual([t.text for t in root.findall(".//{*}Text")][-2:],["request","response"])

    def test_vectors(self):
        self.source("d.drawio", '<mxfile><diagram><mxGraphModel><root><mxCell id="a" vertex="1" '
                    'value="开始" style="ellipse;"><mxGeometry width="120" height="60"/>'
                    '</mxCell></root></mxGraphModel></diagram></mxfile>')
        self.source("s.svg",'<svg><rect width="150" height="60"/><text x="8" y="30">入口</text>'
                    '<circle cx="300" cy="30" r="30"/><line x1="150" y1="30" x2="270" y2="30"/></svg>')
        self.assertEqual(len(self.convert(self.base)),2)
        for name, label in [("s","入口"),("d","开始")]:
            with ZipFile(self.dest/(name+".vsdx")) as z:
                self.assertIn(label,z.read("visio/pages/page1.xml").decode())

    def test_pending_image_and_resume(self):
        src = self.source("doc.md", BLOCK+"\n![截图](review.png)\n"+BLOCK)
        self.convert(src,code=1)
        self.assertFalse((self.dest/"doc.vsdx").exists())
        results = self.convert(src,"--split",code=1)
        self.assertEqual(["created" in r for r in results],[True,False,True])
        review = self.convert(src,"--inspect")[0]
        pages = json.loads(Path(review["review"]).read_text(encoding="utf8"))["pages"]
        self.assertTrue(pages[1]["questions"])
        reviewed = {"nodes":[{"id":"A","text":"核实后的标签"}]}
        self.convert(self.source("doc-02.json",json.dumps({"pages":[reviewed]})))
        self.assertEqual(len(list(self.dest.glob("*.vsdx"))),3)

    def test_batch(self):
        for i in range(10):
            self.source(f"{i}.mmd",FLOW if i<8 else "flowchart TD\nA --> ?")
        result = self.convert(self.base,code=1)
        self.assertEqual(sum("created" in r for r in result),8)
        self.assertEqual(sum("pending" in r for r in result),2)


if __name__ == "__main__":
    unittest.main()
