# 图表示例

## draw.io 文件

![登录流程](architecture.drawio)

![UML 类图](architecture.drawio#page=2)

![AWS 架构](architecture.drawio#AWS%20架构)

## draw.io 导出的 SVG 与 PNG

![导出的 SVG](exported.drawio.svg)

![导出的 PNG](exported.drawio.png)

## draw.io 代码块

```drawio
<mxGraphModel dx="800" dy="600" grid="1" adaptiveColors="auto" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="开始" style="ellipse;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="90" height="50" as="geometry"/></mxCell><mxCell id="b" value="结束" style="ellipse;whiteSpace=wrap;html=1;fillColor=#f8cecc;strokeColor=#b85450;" vertex="1" parent="1"><mxGeometry x="220" y="20" width="90" height="50" as="geometry"/></mxCell><mxCell id="ab" value="下一步" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel>
```

## PlantUML

![UML](uml.puml)

```plantuml
Alice -> Bob : 你好
Bob --> Alice : 收到
```

```plantuml
@startuml
class User {
  +id: int
}
this is not valid
@enduml
```

## Graphviz

```dot
digraph { rankdir=LR; a -> b -> c; a -> c [label="直达"] }
```

```dot
digraph { node [style=filled fillcolor=lightblue]; 提交 -> 构建 -> 发布 }
```

## Excalidraw

![手绘草图](sketch.excalidraw)

## Mermaid

```mermaid
graph LR
  S0[步骤 1] --> S1[步骤 2]
  S1[步骤 2] --> S2[步骤 3]
  S2[步骤 3] --> S3[步骤 4]
  S3[步骤 4] --> S4[步骤 5]
  S4[步骤 5] --> S5[步骤 6]
  S5[步骤 6] --> S6[步骤 7]
  S6[步骤 7] --> S7[步骤 8]
  S7[步骤 8] --> S8[步骤 9]
  S8[步骤 9] --> S9[步骤 10]
  S9[步骤 10] --> S10[步骤 11]
  S10[步骤 11] --> S11[步骤 12]
  S11[步骤 12] --> S12[步骤 13]
  S12[步骤 13] --> S13[步骤 14]
  S13[步骤 14] --> S14[步骤 15]
  S14[步骤 15] --> S15[步骤 16]
  S15[步骤 16] --> S16[步骤 17]
```

普通图片仍按图片显示：![logo](../assets/logo.svg)
