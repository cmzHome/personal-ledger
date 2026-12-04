"""Generate the editable technical plan and source archive using Python's standard library.
Run from any directory: python3 package_delivery.py
No network, dependency installation, or deployment is performed.
"""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from xml.sax.saxutils import escape, quoteattr
import re

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent
NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
relationships = []

def run(text):
    return '<w:r><w:t xml:space="preserve">' + escape(text) + '</w:t></w:r>'

def paragraph(text, style='Normal'):
    pieces=[]
    pos=0
    for match in re.finditer(r'\[([^\]]+)\]\((https?://[^\s)]+)\)', text):
        pieces.append(run(text[pos:match.start()]))
        rid='rId'+str(len(relationships)+3)
        relationships.append((rid,match.group(2)))
        pieces.append('<w:hyperlink r:id="'+rid+'">'+run(match.group(1))+'</w:hyperlink>')
        pos=match.end()
    pieces.append(run(text[pos:]))
    return '<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>'+''.join(pieces)+'</w:p>'

lines=(ROOT/'TECHNICAL_PLAN.md').read_text(encoding='utf-8').splitlines()
body=[]
code=False
for line in lines:
    if line.startswith('```'):
        code=not code
        continue
    if not line.strip():
        continue
    if code:
        body.append(paragraph(line,'Code'))
        continue
    match=re.match(r'^(#{1,3})\s+(.+)$',line)
    if match:
        style={'#':'Title','##':'Heading1','###':'Heading2'}[match.group(1)]
        body.append(paragraph(match.group(2),style))
    else:
        body.append(paragraph(line.replace('**','').replace('`','')))

styles=['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:jc w:val="both"/><w:spacing w:line="360" w:lineRule="auto" w:before="0" w:after="0"/><w:ind w:firstLineChars="200"/></w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/><w:color w:val="000000"/></w:rPr></w:style>']
for style,size,font,align,before,after in [('Title',36,'黑体','center',0,360),('Heading1',32,'黑体','left',280,120),('Heading2',28,'黑体','left',220,100),('Code',20,'宋体','left',0,0)]:
    name={'Heading1':'heading 1','Heading2':'heading 2'}.get(style,style)
    styles.append('<w:style w:type="paragraph" w:styleId="'+style+'"><w:name w:val="'+name+'"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:jc w:val="'+align+'"/><w:ind w:firstLine="0" w:firstLineChars="0"/><w:spacing w:before="'+str(before)+'" w:after="'+str(after)+'"/>' + ('<w:outlineLvl w:val="'+str(int(style[-1])-1)+'"/>' if style.startswith('Heading') else '') + '</w:pPr><w:rPr><w:rFonts w:ascii="'+('Courier New' if style=='Code' else 'Times New Roman')+'" w:hAnsi="Times New Roman" w:eastAsia="'+font+'"/>'+('' if style=='Code' else '<w:b/>')+'<w:color w:val="000000"/><w:sz w:val="'+str(size)+'"/></w:rPr></w:style>')
section='<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708"/><w:pgNumType w:start="1"/></w:sectPr>'
parts={
'[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
'_rels/.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+REL+'/officeDocument" Target="word/document.xml"/></Relationships>',
'word/document.xml':'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="'+NS+'" xmlns:r="'+REL+'"><w:body>'+''.join(body)+section+'</w:body></w:document>',
'word/styles.xml':'<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="'+NS+'">'+''.join(styles)+'</w:styles>',
'word/footer1.xml':'<?xml version="1.0" encoding="UTF-8"?><w:ftr xmlns:w="'+NS+'"><w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>',
'word/_rels/document.xml.rels':'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+REL+'/styles" Target="styles.xml"/><Relationship Id="rId2" Type="'+REL+'/footer" Target="footer1.xml"/>'+''.join('<Relationship Id="'+rid+'" Type="'+REL+'/hyperlink" Target='+quoteattr(url)+' TargetMode="External"/>' for rid,url in relationships)+'</Relationships>'
}
docpath=OUTPUT/'个人记账平台技术方案.docx'
with ZipFile(docpath,'w',ZIP_DEFLATED) as archive:
    for name,content in parts.items():
        archive.writestr(name,content.encode('utf-8'))
archivepath=OUTPUT/'个人记账平台工程.zip'
with ZipFile(archivepath,'w',ZIP_DEFLATED) as archive:
    for path in ROOT.rglob('*'):
        if path.is_file() and not any(part in {'.git','node_modules','dist','.cache'} for part in path.relative_to(ROOT).parts):
            archive.write(path,'personal-ledger/'+str(path.relative_to(ROOT)))
print(str(docpath))
print(str(archivepath))
