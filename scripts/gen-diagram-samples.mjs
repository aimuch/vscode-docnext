// Generates samples/diagrams: one file per diagram format plus a Markdown page that embeds
// them all. Run on its own or as part of `npm run samples`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, deflateSync, crc32 } from 'node:zlib';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'diagrams');
mkdirSync(out, { recursive: true });
const write = (name, data) => {
  writeFileSync(join(out, name), data);
  console.log('wrote', `samples/diagrams/${name}`);
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------------------------------------------------------------- draw.io

const box = (id, value, style, x, y, w, h, parent = '1') =>
  `<mxCell id="${id}" value="${esc(value)}" style="${style}" vertex="1" parent="${parent}"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
const edge = (id, value, source, target, style = '') =>
  `<mxCell id="${id}" value="${esc(value)}" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;${style}" edge="1" parent="1" source="${source}" target="${target}"><mxGeometry relative="1" as="geometry"/></mxCell>`;
const model = (cells) =>
  `<mxGraphModel dx="800" dy="600" grid="1" adaptiveColors="auto" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel>`;
/** draw.io's compressed page format: deflate-raw of the percent-encoded XML, in base64. */
const compressed = (xml) => deflateRawSync(Buffer.from(encodeURIComponent(xml))).toString('base64');

const member = 'text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=4;';
const classBox = (id, name, rows, x, y) => [
  box(id, name, 'swimlane;fontStyle=1;childLayout=stackLayout;startSize=28;fillColor=#dae8fc;strokeColor=#6c8ebf;html=1;', x, y, 180, 28 + rows.length * 24),
  ...rows.map((row, i) => box(`${id}-${i}`, row, member, 0, 28 + i * 24, 180, 24, id)),
];

const flow = model([
  box('user', '用户', 'shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;', 40, 70, 30, 60),
  box('web', '<b>Web 前端</b><br>React', 'rounded=1;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;', 160, 70, 120, 60),
  box('check', '已登录？', 'rhombus;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;', 350, 60, 110, 80),
  box('api', 'API 网关', 'rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;', 540, 70, 120, 60),
  box('db', 'MySQL', 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;size=15;fillColor=#e1d5e7;strokeColor=#9673a6;', 560, 200, 80, 80),
  box('login', '登录页', 'rounded=0;whiteSpace=wrap;html=1;dashed=1;', 345, 210, 120, 50),
  edge('e1', '', 'user', 'web'),
  edge('e2', '请求', 'web', 'check'),
  edge('e3', '是', 'check', 'api'),
  edge('e4', '否', 'check', 'login'),
  edge('e5', 'SQL', 'api', 'db', 'startArrow=classic;'),
]);
const uml = model([
  ...classBox('animal', 'Animal', ['+ name: String', '+ speak(): void'], 220, 40),
  ...classBox('dog', 'Dog', ['+ breed: String', '+ fetch(): void'], 80, 200),
  ...classBox('cat', 'Cat', ['+ indoor: boolean'], 360, 200),
  edge('i1', '', 'dog', 'animal', 'endArrow=block;endFill=0;endSize=14;'),
  edge('i2', '', 'cat', 'animal', 'endArrow=block;endFill=0;endSize=14;'),
]);
const aws = (icon, colour) =>
  `sketch=0;outlineConnect=0;fontColor=#232F3E;fillColor=${colour};strokeColor=#ffffff;verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=12;aspect=fixed;shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.${icon};`;
const cloud = model([
  box('gw', 'API Gateway', aws('api_gateway', '#E7157B'), 40, 60, 78, 78),
  box('fn', 'Lambda', aws('lambda', '#ED7100'), 220, 60, 78, 78),
  box('ddb', 'DynamoDB', aws('dynamodb', '#C925D1'), 400, 60, 78, 78),
  box('task', 'BPMN 任务', 'points=[];shape=mxgraph.bpmn.task;whiteSpace=wrap;rectStyle=rounded;html=1;taskMarker=user;', 560, 64, 120, 70),
  edge('c1', '', 'gw', 'fn'),
  edge('c2', '', 'fn', 'ddb'),
  edge('c3', '', 'ddb', 'task', 'dashed=1;'),
]);

const mxfile =
  `<mxfile host="docnext"><diagram id="p1" name="登录流程">${flow}</diagram>` +
  `<diagram id="p2" name="UML 类图">${uml}</diagram><diagram id="p3" name="AWS 架构">${compressed(cloud)}</diagram></mxfile>`;
write('architecture.drawio', mxfile);

// Exports carry the source next to a flat picture (here only a placeholder picture).
write(
  'exported.drawio.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60" viewBox="0 0 200 60" content="${esc(mxfile)}"><rect width="200" height="60" fill="#eee"/><text x="100" y="35" text-anchor="middle" font-size="14">flat export</text></svg>\n`,
);
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};
const header = Buffer.from([0, 0, 0, 64, 0, 0, 0, 32, 8, 0, 0, 0, 0]);
write(
  'exported.drawio.png',
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from(`mxfile\0${encodeURIComponent(mxfile)}`, 'latin1')),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 32 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 0xdd)]))))),
    chunk('IEND', Buffer.alloc(0)),
  ]),
);

// ---------------------------------------------------------------- PlantUML

write(
  'common.iuml',
  `@startuml
skinparam shadowing false
skinparam roundCorner 8
@enduml
`,
);
write(
  'uml.puml',
  `@startuml 登录时序
!include common.iuml
actor 用户
participant "Web 前端" as Web
database MySQL
用户 -> Web : 提交表单
activate Web
Web -> MySQL : SELECT user
MySQL --> Web : row
Web --> 用户 : 登录成功
deactivate Web
@enduml

@startuml 类图
interface Shape {
  +area(): double
}
class Circle {
  -radius: double
}
class Square {
  -side: double
}
Shape <|.. Circle
Shape <|.. Square
Circle "1" o-- "*" Point
@enduml

@startmindmap
* DocNext
** 表格
** 文档
** 图表
*** draw.io
*** PlantUML
@endmindmap
`,
);

// ---------------------------------------------------------------- Graphviz

write(
  'pipeline.dot',
  `digraph pipeline {
  rankdir=LR;
  node [shape=box];
  source -> parse -> { lint typecheck } -> bundle -> publish;
  publish [shape=doublecircle];
}
`,
);

// ---------------------------------------------------------------- Excalidraw

const base = {
  angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2,
  strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, version: 1,
  versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
};
let seed = 11;
const ex = (id, type, x, y, width, height, more = {}) => ({ ...base, id, type, x, y, width, height, seed: (seed += 97), ...more });
const label = (id, text, x, y, width, more = {}) =>
  ex(id, 'text', x, y, width, 25, { text, originalText: text, fontSize: 20, fontFamily: 5, textAlign: 'center', verticalAlign: 'middle', containerId: null, lineHeight: 1.25, autoResize: true, ...more });
write(
  'sketch.excalidraw',
  `${JSON.stringify(
    {
      type: 'excalidraw',
      version: 2,
      source: 'docnext',
      elements: [
        ex('r', 'rectangle', 0, 0, 180, 90, { backgroundColor: '#a5d8ff', fillStyle: 'hachure', roundness: { type: 3 } }),
        label('rt', '浏览器 Browser', 10, 32, 160, { containerId: 'r' }),
        ex('a', 'arrow', 190, 45, 140, 0, { points: [[0, 0], [70, -20], [140, 0]], roundness: { type: 2 }, startArrowhead: null, endArrowhead: 'arrow' }),
        label('at', 'fetch', 235, 13, 50, { containerId: 'a' }),
        ex('d', 'diamond', 340, -15, 150, 120, { backgroundColor: '#ffec99', roundness: { type: 2 } }),
        label('dt', 'cache?', 375, 32, 80),
        ex('e', 'ellipse', 560, 0, 160, 90, { backgroundColor: '#b2f2bb', fillStyle: 'cross-hatch', strokeStyle: 'dashed' }),
        label('et', 'Server', 600, 32, 80),
        ex('b', 'arrow', 495, 45, 60, 0, { points: [[0, 0], [60, 0]], endArrowhead: 'triangle', startArrowhead: 'dot' }),
        ex('el', 'arrow', 415, 110, 225, 60, { points: [[0, 0], [0, 60], [225, 60], [225, -15]], elbowed: true, strokeColor: '#e03131', endArrowhead: 'arrow', startArrowhead: null }),
        ex('f', 'freedraw', 20, 130, 150, 40, { strokeColor: '#1971c2', simulatePressure: true, points: Array.from({ length: 40 }, (_, i) => [i * 4, Math.sin(i / 3) * 18 + 20]) }),
      ],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    },
    null,
    1,
  )}\n`,
);

write('states.mmd', 'stateDiagram-v2\n  [*] --> 草稿\n  草稿 --> 审核中: 提交\n  审核中 --> 已发布: 通过\n  审核中 --> 草稿: 退回\n  已发布 --> [*]\n');

// ---------------------------------------------------------------- Markdown

const wide = Array.from({ length: 16 }, (_, i) => `  S${i}[步骤 ${i + 1}] --> S${i + 1}[步骤 ${i + 2}]`).join('\n');
const fence = '```';
write(
  'diagrams.md',
  `# 图表示例

## draw.io 文件

![登录流程](architecture.drawio)

![UML 类图](architecture.drawio#page=2)

![AWS 架构](architecture.drawio#AWS%20架构)

## draw.io 导出的 SVG 与 PNG

![导出的 SVG](exported.drawio.svg)

![导出的 PNG](exported.drawio.png)

## draw.io 代码块

${fence}drawio
${model([
  box('a', '开始', 'ellipse;whiteSpace=wrap;html=1;', 20, 20, 90, 50),
  box('b', '结束', 'ellipse;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;', 220, 20, 90, 50),
  edge('ab', '下一步', 'a', 'b'),
])}
${fence}

## PlantUML

![UML](uml.puml)

${fence}plantuml
Alice -> Bob : 你好
Bob --> Alice : 收到
${fence}

${fence}plantuml
@startuml
class User {
  +id: int
}
this is not valid
@enduml
${fence}

## Graphviz

${fence}dot
digraph { rankdir=LR; a -> b -> c; a -> c [label="直达"] }
${fence}

${fence}dot
digraph { node [style=filled fillcolor=lightblue]; 提交 -> 构建 -> 发布 }
${fence}

## Excalidraw

![手绘草图](sketch.excalidraw)

## Mermaid

${fence}mermaid
graph LR
${wide}
${fence}

普通图片仍按图片显示：![logo](../assets/logo.svg)
`,
);
