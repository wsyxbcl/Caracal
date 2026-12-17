# Caracal 界面约定

时序、物种、媒体共用 `css/app.css`。新增图表优先复用 HTML 结构与主题变量。组件只在需要共同管理行为时提取成 JavaScript，现有的缩放和图表导出由 `js/chart-frame.js` 管理。

## 布局

每个分析面板依次展示标题、必要的统计口径、参数、图表、与当前数据相关的提示。参数左对齐，标签在控件上方。保存、全屏等操作留在图表工具条。空状态隐藏不可用的参数并说明下一步。

```html
<div class="panel">
  <h2>图表标题</h2>
  <p>必要的统计口径</p>
  <div class="toolbar chart-options">
    <div class="control">
      <label for="example">参数</label>
      <select id="example"></select>
    </div>
  </div>
  <div class="chart-frame"></div>
</div>
```

- 多个选项或名称较长时用原生 select。需要更多宽度时给 control 加 control-wide。
- 两三个互斥视图使用 segmented 和 button.secondary，以 aria-pressed 表示当前选择。活动节律和媒体视图使用相同样式。
- 多选按钮使用独立圆角和间距，每项通过 aria-pressed 表示是否选中。媒体标注的性别和年龄阶段使用这种方式。
- 工具栏可换行，窄屏参数按行展示。不要在单个图表里另设紧凑版输入样式。
- 文字写入 js/i18n.js。图例只标指标和范围，不重复公式。提示保留会改变用户判断的内容，例如统计单位、缺失数据、覆盖风险。

## 配色与验收

- 控件成对使用 --card 和 --ink，辅助文字用 --muted。强调按钮用 --accent 和 --on-accent，悬停、选中、禁用也要核对前景和背景。
- 分类色、单系列柱色、连续色阶分别表达不同含义。单系列柱色共用 src/render.rs 的 single_series_color。RAI 图例和数据共用 raiColor，零检出为白色，缺坐标或无有效工作日的位点不绘制。
- 深色主题只调整底图瓦片。影像保留原色，地形降低亮度，街道图使用深色滤镜。数据图层、悬浮提示和图例单独控制。
- 检查中文、英文、浅色、深色和窄屏。重点检查下拉选项、悬停、焦点、零值和图例边界。合成数据测试运行 `node web/test/run.mjs --no-native quality`。真实底图和物种数据另运行 `map activity` 套件。
