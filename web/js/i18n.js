// The English and Chinese UI strings, and the current language.



export const LANGUAGE_STORAGE_KEY = "serval_charton.lang";
export let currentLang = detectInitialLanguage();
const I18N = {
    en: {
        static: {
            page_title: "Caracal · Camtrap datetime visualizer",
            eyebrow: "Charton + Polars + WASM",
            lang_label: "Language",
            hero_title: "Camera-trap data explorer",
            hero_copy: "",
            intro_lede:
                "Explore camera-trap data entirely in your browser: timestamp activity and time-of-day patterns, or per-species counts, taxonomy filters, activity rhythms and abundance maps. Nothing leaves your device.",
            intro_offline:
                "100% offline — your CSV never leaves your device",
            intro_tech: "Rust · WASM · Charton · Polars",
            nav_upload: "Upload",
            nav_controls: "Controls",
            nav_overview: "Overview",
            nav_detail: "Detail",
            nav_hours: "Hours",
            nav_inventory: "Deployments table",
            nav_species: "Species",
            nav_activity: "Activity",
            nav_map: "Abundance",
            time_project: "Project",
            time_collection: "Collection",
            time_scope_hint: "This is a large multi-collection dataset — pick a collection to render its time-analysis charts.",
            time_scope_prompt: "Select a project and collection above to render the time-analysis charts.",
            parsing: "Parsing CSV…",
            metric_rows: "Rows",
            metric_deployments: "Deployments",
            metric_range: "Range",
            metric_runtime: "Runtime",
            metric_runtime_value: "Rust/WASM",
            upload_title: "Upload CSV",
            upload_label: "CSV file",
            upload_label_fallback: "CSV file (fallback)",
            filedrop_text: "Upload CSV",
            filedrop_hint: "or drop a file here",
            upload_note:
                "Edit the datetimes and reload to update the charts.",
            reload_source: "Reload current source",
            header_upload: "Upload",
            header_reload: "Reload",
            current_source_label: "Current source:",
            controls_title: "Controls",
            controls_copy: "",
            bucket_label: "Overview bucket",
            deployment_label: "Detail deployment",
            path_level_label: "Deployment path level",
            path_level_detected: "(auto-detected)",
            path_level_hint:
                "No deployment column found. Deployments were derived from the path (e.g. {sample}). Pick the level that names the deployment.",
            overview_title: "Overview heatmap",
            overview_copy:
                "Compare deployments over time. Click a row to focus that deployment in the detail chart.",
            overview_placeholder:
                "Upload a CSV to render the Overview heatmap.",
            detail_title: "Deployment detail",
            detail_copy_base:
                "Each point is one media item. Images are nudged up-left and videos down-right.",
            detail_placeholder:
                "Upload a CSV to render the Deployment detail.",
            hour_title: "Hour-of-day heatmap",
            hour_copy:
                "Compare active hours across deployments. Click a row to focus that deployment in the detail chart on the left.",
            hour_placeholder:
                "Upload a CSV to render the Hour-of-day heatmap.",
            inventory_title: "Deployment inventory",
            inventory_copy:
                "Deployment info table. Export trap_info template.",
            inventory_placeholder:
                "Upload a CSV to populate the Deployment inventory.",
            inventory_empty: "No deployment summaries available.",
            inventory_export: "Export trap_info template",
            inventory_header_deployment: "Deployment",
            inventory_header_media_count: "Media count",
            inventory_header_first_seen: "First seen",
            inventory_header_last_seen: "Last seen",
            inventory_header_media_types: "Media types",
            upload_copy:
                "Currently only [serval tags.csv](https://github.com/wsyxbcl/Serval/blob/master/docs/tags_csv_schema.md) is supported, usually produced by `serval observe -x` or `serval xmp init --info`. [Camtrap DP](https://camtrap-dp.tdwg.org/) support is planned.",
            reload_unsupported:
                "This browser re-opens the file picker on Reload (no one-click reload from disk).",
        },
        bucket: {
            day: "day",
            week: "week",
            month: "month",
        },
        error: {
            no_svg: "Chart rendering returned no SVG.",
            wasm_not_ready: "WASM runtime is not ready yet.",
            reload_without_source:
                "Load a CSV before trying to reload it.",
            export_without_data:
                "Load a CSV before exporting the trap_info template.",
            deploy_from_path_failed:
                "Could not derive a deployment from the path column for every row (the paths do not share a consistent directory structure). Please add a 'deployment' column to the CSV and reload.",
            deploy_path_level_invalid:
                "This path level doesn't name a deployment for every row. Pick a different level below, or add a 'deployment' column to the CSV and reload.",
        },
        chart: {
            chart: "Chart",
            reset: "Reset",
            fullscreen: "Full screen",
            close: "Close",
            zoom_workspace: "Zoom and pan in a larger workspace.",
            zoom_level:
                'Zoom <strong data-role="zoom-label">100%</strong>.',
            zoom_hint:
                'Zoom <strong data-role="zoom-label">100%</strong>. Use Shift + wheel to zoom, then Shift + drag or middle-drag to pan.',
            overview_title: "Overview heatmap",
            overview_subtitle:
                "Compare deployments over time. Click a row to focus that deployment.",
            detail_title: "Deployment detail: {deployment}",
            detail_subtitle:
                "Images are nudged up-left and videos down-right.",
            hour_title: "Hour-of-day heatmap",
            hour_subtitle:
                "Compare active hours across deployments. Click a row to focus that deployment in the detail chart on the left.",
        },
        dynamic: {
            detail_copy_selected:
                "Each point is one media item for {deployment}. Images are nudged up-left and videos down-right.",
            detail_caption:
                "{count} media items from {start} through {end}. Media types: {media_breakdown}.",
            range: "{start} to {end}",
        },
        species: {
            mode_time: "Time analysis",
            mode_species: "Species analysis",
            mode_species_hint: "Add a 'species' column to enable",
            title: "Species stats",
            copy: "Per-species counts from the same CSV — filter by project, then collection and deployment.",
            project: "Project",
            metric: "Metric",
            metric_detections: "Detections",
            metric_captures: "Independent captures",
            collections: "Collections",
            deployments: "Deployments",
            taxon_class: "Class",
            taxon_order: "Order",
            taxon_family: "Family",
            taxon_genus: "Genus",
            taxon_species: "Species",
            hide_nonanimals: "Hide non-animals (rank = null)",
            filter_placeholder: "Filter species…",
            open_time: "Time analysis",
            open_time_named: "Time analysis: {name} →",
            export_csv: "Export CSV",
            placeholder: "Pick a project to render species counts.",
            col_species: "Species",
            col_scientific: "Scientific name",
            col_detections: "Detections",
            col_captures: "Independent captures",
            activity_title: "Activity by hour",
            activity_copy:
                "Independent events by hour of day for the selected species (all deployments combined); each event counted once, at its first detection.",
            map_title: "RAI map (5 km grid)",
            map_copy_prefix:
                "Relative Abundance Index = events ÷ camera-days × 100, summed into 5 km cells. Needs ",
            map_copy_suffix: " columns.",
            select_prompt: "Select a species (click a row) to see its activity and abundance map.",
            ms_all: "All",
            ms_selected: "{n} selected",
            ms_clear: "Clear",
            stat: "{c} collections · {d} deployments",
            stat_sel:
                " · filtered to {c} collection(s), {d} deployment(s)",
        },
    },
    zh: {
        static: {
            page_title: "Caracal · 红外相机数据可视化",
            eyebrow: "Charton + Polars + WASM",
            lang_label: "语言",
            hero_title: "红外相机数据分析",
            hero_copy: "",
            intro_lede:
                "在浏览器中离线分析红外相机数据：时间活动与每日节律，或物种统计、分类筛选、活动节律与相对多度分布图。数据不离开本地设备。",
            intro_offline: " 基于 WASM，数据不出浏览器 · 100% 离线",
            intro_tech: "Rust · WASM · Charton · Polars",
            nav_upload: "上传",
            nav_controls: "控制",
            nav_overview: "总览",
            nav_detail: "明细",
            nav_hours: "时段",
            nav_inventory: "位点表",
            nav_species: "物种统计",
            nav_activity: "活动节律",
            nav_map: "相对多度分布",
            time_project: "项目",
            time_collection: "Collection",
            time_scope_hint: "这是一个较大的多 collection 数据集 —— 请选择一个 collection 以渲染其时间分析图表。",
            time_scope_prompt: "在上方选择项目与 collection 以渲染时间分析图表。",
            parsing: "正在解析 CSV…",
            metric_rows: "记录数",
            metric_deployments: "位点数",
            metric_range: "时间范围",
            metric_runtime: "Runtime",
            metric_runtime_value: "Rust/WASM",
            upload_title: "上传 CSV",
            upload_label: "CSV 文件",
            upload_label_fallback: "CSV 文件（备用）",
            filedrop_text: "上传 CSV",
            filedrop_hint: "或将文件拖入此处",
            upload_note: "修改时间后重新加载即可更新图表。",
            reload_source: "重新加载当前数据源",
            header_upload: "上传",
            header_reload: "重新加载数据",
            current_source_label: "当前数据源：",
            controls_title: "控制面板",
            controls_copy: "",
            bucket_label: "总览图时间尺度",
            deployment_label: "明细图位点",
            path_level_label: "位点路径层级",
            path_level_detected: "（自动识别）",
            path_level_hint:
                "未找到 deployment 列，已从路径推断位点。可通过“位点路径层级”修改。",
            overview_title: "位点时间总览",
            overview_copy:
                "用于比较不同位点在时间上的分布。点击某一行可聚焦到下方明细图。",
            overview_placeholder: "上传 CSV 后显示位点时间总览。",
            detail_title: "位点媒体明细图",
            detail_copy_base:
                "每个点代表一个媒体（图片会向左上偏移，视频会向右下偏移）",
            detail_placeholder: "上传 CSV 后显示位点媒体明细图。",
            hour_title: "时段热力图",
            hour_copy:
                "用于比较不同位点的活跃时段。点击某一行可聚焦到左侧明细图。",
            hour_placeholder: "上传 CSV 后显示时段热力图。",
            inventory_title: "位点信息表",
            inventory_copy: "位点信息表，可导出 trap_info 模板。",
            inventory_placeholder: "上传 CSV 后显示位点信息表。",
            inventory_empty: "没有可用的 deployment 汇总信息。",
            inventory_export: "导出 trap_info 模板",
            inventory_header_deployment: "位点",
            inventory_header_media_count: "媒体数量",
            inventory_header_first_seen: "开始时间",
            inventory_header_last_seen: "结束时间",
            inventory_header_media_types: "媒体类型",
            upload_copy:
                "目前仅支持 [serval tags.csv](https://github.com/wsyxbcl/Serval/blob/master/docs/tags_csv_schema.md)，通常由 `serval observe -x` 或 `serval xmp init --info` 初始化 xmp 时生成。后续将支持 [Camtrap DP](https://camtrap-dp.tdwg.org/)。",
            reload_unsupported:
                "本浏览器点击“重新加载”会再次打开文件选择框（不支持从磁盘一键重新加载）。",
        },
        bucket: {
            day: "天",
            week: "周",
            month: "月",
        },
        error: {
            no_svg: "图表渲染后未返回 SVG。",
            wasm_not_ready: "WASM 运行时尚未就绪。",
            reload_without_source: "请先加载 CSV，再执行重新加载。",
            export_without_data:
                "请先加载 CSV，再导出 trap_info 模板。",
            deploy_from_path_failed:
                "无法从 path 列为每一行推断出位点（路径的目录层级不一致）。请在 CSV 中添加 deployment 列后重新加载。",
            deploy_path_level_invalid:
                "该路径层级无法为每一行确定位点。请在下方改选其他层级，或在 CSV 中添加 deployment 列后重新加载。",
        },
        chart: {
            chart: "图表",
            reset: "重置",
            fullscreen: "全屏",
            close: "关闭",
            zoom_workspace: "可在更大的视图中缩放和平移。",
            zoom_level:
                '缩放 <strong data-role="zoom-label">100%</strong>。',
            zoom_hint:
                '缩放 <strong data-role="zoom-label">100%</strong>。使用 Shift + 滚轮缩放，再用中键拖拽或 Shift + 拖拽进行平移。',
            overview_title: "概览热力图",
            overview_subtitle:
                "用于比较不同位点在时间上的分布。点击某一行可聚焦到该位点。",
            detail_title: "位点媒体明细图：{deployment}",
            detail_subtitle:
                "图片会略微向左上偏移，视频会略微向右下偏移。",
            hour_title: "时段热力图",
            hour_subtitle:
                "用于比较不同位点的活跃时段。点击某一行可聚焦到左侧明细图。",
        },
        dynamic: {
            detail_copy_selected:
                "{deployment} 的每个点代表一个媒体。图片会略微向左上偏移，视频会略微向右下偏移。",
            detail_caption:
                "{start} 至 {end} 共 {count} 个媒体。媒体类型：{media_breakdown}。",
            range: "{start} 至 {end}",
        },
        species: {
            mode_time: "时序分析",
            mode_species: "物种分析",
            mode_species_hint: "需包含 species 列",
            title: "物种统计",
            copy: "",
            project: "项目",
            metric: "统计指标",
            metric_detections: "有效探测次数",
            metric_captures: "独立捕获次数",
            collections: "监测",
            deployments: "位点",
            taxon_class: "纲",
            taxon_order: "目",
            taxon_family: "科",
            taxon_genus: "属",
            taxon_species: "种",
            hide_nonanimals: "隐藏非动物（rank = null）",
            filter_placeholder: "筛选物种…",
            open_time: "时间分析",
            open_time_named: "时间分析：{name} →",
            export_csv: "导出 CSV",
            placeholder: "选择项目以显示物种统计。",
            col_species: "物种",
            col_scientific: "学名",
            col_detections: "有效探测次数",
            col_captures: "独立捕获次数",
            activity_title: "每日活动节律",
            activity_copy: "按独立捕获事件统计（以 30 分钟计算）",
            map_title: "RAI 分布图（5 公里网格）",
            map_copy_prefix:
                "相对多度指数 = 事件数 ÷ 相机工作日 × 100，按 5 公里网格汇总。需要 ",
            map_copy_suffix: " 列。",
            select_prompt: "选择一个物种（点击表格行）以查看其活动节律与相对多度分布。",
            ms_all: "全部",
            ms_selected: "已选 {n}",
            ms_clear: "清除",
            stat: "{c} 个 collection · {d} 个位点",
            stat_sel: " · 已筛选 {c} 个 collection、{d} 个位点",
        },
    },
};

function detectInitialLanguage() {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (saved === "en" || saved === "zh") {
        return saved;
    }

    return navigator.language?.toLowerCase().startsWith("zh")
        ? "zh"
        : "en";
}

function formatMessage(template, params = {}) {
    return Object.entries(params).reduce(
        (text, [key, value]) =>
            text.replaceAll(`{${key}}`, String(value)),
        template,
    );
}

export function t(section, key, params = {}) {
    const template =
        I18N[currentLang]?.[section]?.[key] ??
        I18N.en?.[section]?.[key] ??
        key;
    return formatMessage(template, params);
}

export function bucketLabel(value) {
    return (
        I18N[currentLang]?.bucket?.[value] ??
        I18N.en.bucket[value] ??
        value
    );
}

export function setLang(lang) {
    currentLang = lang;
}
