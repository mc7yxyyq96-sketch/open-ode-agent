import { officeRel, officeZip, relationships } from './work-office-xml'

const ppt = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const draw = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const ns = 'xmlns:p="' + ppt + '" xmlns:a="' + draw + '" xmlns:r="' + officeRel + '"'
const tree = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
const themeColors = {
  dk1: '142E2B', lt1: 'FFFFFF', dk2: '405D58', lt2: 'F6F5EF', accent1: '087A66', accent2: 'DC704F',
  accent3: '476795', accent4: 'D2E6D7', accent5: 'ECCC7D', accent6: 'AE91BE', hlink: '126A9F', folHlink: '6F498A',
}
const colors = Object.entries(themeColors).map(([n, c]) => '<a:' + n + '><a:srgbClr val="' + c + '"/></a:' + n + '>').join('')
const fonts = '<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>'
const style = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
const theme = '<a:theme xmlns:a="' + draw + '" name="Jade"><a:themeElements>' +
  '<a:clrScheme name="Jade">' + colors + '</a:clrScheme><a:fontScheme name="Jade">' +
  '<a:majorFont>' + fonts + '</a:majorFont><a:minorFont>' + fonts + '</a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Jade"><a:fillStyleLst>' + style.repeat(3) + '</a:fillStyleLst><a:lnStyleLst>' +
  [6350, 12700, 19050].map(w => '<a:ln w="' + w + '">' + style + '</a:ln>').join('') +
  '</a:lnStyleLst><a:effectStyleLst>' + '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) +
  '</a:effectStyleLst><a:bgFillStyleLst>' + style.repeat(3) + '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>'
const master = '<p:sldMaster ' + ns + '><p:cSld>' + tree + '</p:spTree></p:cSld>' +
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'
const inherit = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>'
const layout = '<p:sldLayout ' + ns + ' type="blank" preserve="1"><p:cSld name="Blank">' + tree + '</p:spTree></p:cSld>' + inherit + '</p:sldLayout>'

/** All package names and relationships are local and fixed by the host.
 * Only XML-escaped text nodes in slide bodies carry report data. */
export function slidePackage(pages: { background: string; body: string }[]) {
  const parts: Record<string, string> = {
    '_rels/.rels': relationships([['officeDocument', 'ppt/presentation.xml']]),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']]),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': relationships([['slideMaster', '../slideMasters/slideMaster1.xml']]),
  }
  let types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
  function part(file: string, kind: string, content: string) {
    parts['ppt/' + file] = content
    const mime = kind === 'theme' ? kind : 'presentationml.' + kind
    types += '<Override PartName="/ppt/' + file + '" ContentType="application/vnd.openxmlformats-officedocument.' + mime + '+xml"/>'
  }
  part('theme/theme1.xml', 'theme', theme)
  part('slideMasters/slideMaster1.xml', 'slideMaster', master)
  part('slideLayouts/slideLayout1.xml', 'slideLayout', layout)
  const refs: [string, string][] = [['slideMaster', 'slideMasters/slideMaster1.xml']]
  let ids = ''
  pages.forEach(({ background, body }, i) => {
    const file = 'slide' + (i + 1) + '.xml'
    part('slides/' + file, 'slide', '<p:sld ' + ns + '><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="' + background +
      '"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' + tree + body + '</p:spTree></p:cSld>' + inherit + '</p:sld>')
    parts['ppt/slides/_rels/' + file + '.rels'] = relationships([['slideLayout', '../slideLayouts/slideLayout1.xml']])
    refs.push(['slide', 'slides/' + file])
    ids += '<p:sldId id="' + (256 + i) + '" r:id="rId' + (i + 2) + '"/>'
  })
  part('presentation.xml', 'presentation.main', '<p:presentation ' + ns + '><p:sldMasterIdLst>' +
    '<p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>' + ids + '</p:sldIdLst>' +
    '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
  parts['ppt/_rels/presentation.xml.rels'] = relationships(refs)
  return officeZip({ '[Content_Types].xml': types + '</Types>', ...parts })
}
