// 【已退休 · 2026-12-04 15:18，MD 确认】已被 @daweifu/capability-menu 0.3.0 取代，停止维护；仅留历史备份。
// ⛔ 不要再按本面板修改 _插件勾选.md，也不要再据此生成 preset / apply。
// 场景 × 插件目录面板（自包含；被 renderers.js 动态加载，点标题栏 ⟳ 即整体重载）
// 历史正本 = 外壳\scenarios\_插件勾选.md。以下逻辑仅保留供追溯，不再使用。
// 两个「待加载池」靠三份现成清单做差集（渲染层没有列目录 IPC，所以全部走单文件读取）：
//   场景池 = _场景身份索引.md 的场景 id  - 勾选表已登记行
//   插件池 = profiles\web\package.json 的 dsh.profile.bundles - 6 个引擎基建 - 第二节已登记包名
// 三段分离（写进界面顶部）：加载＝只登记（默认全空）／勾选＝授权（只改表）／apply＋重启＋换绑＝生效（面板不做）。
(function () {
  'use strict';
  var ID = 'btn-plugin-catalog';
  var lastMsg = '';
  var S = null;                 // 当前状态：{ paths, text, head, data, scenes, bundles, registered, dirty }
  // 6 个引擎基建 bundle：它们不是「可勾的能力包」，永不进待加载池
  var BASE = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@dsh-market/plugin',
              'dsh-agent-compaction', 'dsh-agent-pruner', 'dsh-compaction-weave'];
  // 显示名与说明只属于界面层：正本里的 shell+fs / search 等稳定列 id 不变，生成器仍按它们展开。
  // 第三方包的 version / desc 来自工作台 DSH_HOME\profiles\web\node_modules 下已安装的 package.json。
  var CATALOG = {
    'shell+fs': {
      label: '终端与文件',
      desc: '让场景能执行本地命令、读取和修改文件，并查看图片。属于工作台的基础读写能力。',
      pkgs: ['@deepseek-ai/dsh-tool-pwsh', '@deepseek-ai/dsh-tool-fs'],
      tools: ['pwsh', 'read', 'read_image', 'write', 'edit', 'working_directory']
    },
    'search': {
      label: '文件搜索',
      desc: '在指定目录里查找文件和搜索文本内容，不负责修改文件。',
      pkgs: ['@deepseek-ai/dsh-tool-fs-search'],
      tools: ['glob', 'grep']
    },
    'skill': {
      label: '技能',
      desc: '发现并加载场景可用的技能卡，把专项操作说明按需带入会话。',
      pkgs: ['@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-tool-skill'],
      tools: ['skill']
    },
    'web': {
      label: '网页检索',
      desc: '搜索互联网并抓取网页正文，适合需要外部资料的场景。',
      pkgs: ['@deepseek-ai/dsh-tool-web'],
      tools: ['web_search', 'web_fetch']
    },
    'todo/ask': {
      label: '待办、提问与交付',
      desc: '记录任务进度、向机主提问，以及把生成的文件展示到面板。',
      pkgs: ['@deepseek-ai/dsh-tool-todo', '@deepseek-ai/dsh-tool-ask-user', '@deepseek-ai/dsh-tool-present'],
      tools: ['todo_write', 'ask_user_question', 'present']
    },
    'delegate': {
      label: '子代理与工作流',
      desc: '把任务派给子代理、组织多步工作流，并提供计划模式；勾选后当前场景才获得这类协作能力。',
      pkgs: ['@deepseek-ai/dsh-tool-subagent-control', '@deepseek-ai/dsh-tool-subagent',
             '@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow',
             '@deepseek-ai/dsh-plan-mode'],
      tools: ['subagent', 'subagent_fork', 'workflow', 'exit_plan_mode']
    },
    'industry': {
      label: '产业研究',
      desc: '公司与产业研究能力包：产业链建模、政策/新闻跟踪、公司扫描、可追溯研究报告。仅用于研究，不构成投资建议。',
      pkgs: ['dsh-industry-research'],
      version: '0.3.27',
      tools: ['company_scan', 'industry_map', 'industry_report', 'industry_track']
    },
    'video': {
      label: '视频分镜',
      desc: '把视频转成可引用的分镜图、时间索引和台词定位；支持 B 站索引与弹幕整理。',
      pkgs: ['dsh-video-storyboard'],
      version: '0.8.1',
      tools: ['video_storyboard', 'video_zoom', 'video_probe', 'video_locate', 'video_subtitles',
              'video_index', 'video_danmaku', 'video_help', 'video_storyboard_settings']
    },
    'fast': {
      label: '性能诊断',
      desc: '只读采集会话加载、压缩、上下文注入量、缓存命中率等性能数据，提供 /fast 命令与 fast_report。',
      pkgs: ['dsh-fast'],
      version: '0.2.31',
      tools: ['fast_report']
    },
    'mnemon': {
      label: '记忆系统（记忆空间）',
      desc: '运行时记忆常驻、项目档案与记忆空间按需检索、一键存入与技能自进化。' +
            '当前 11 行全勾＝机主选择「全局用」；这不是插件类别，只是这一列的勾法 —— ' +
            '想只在某个场景用，取消其它格子即可。',
      pkgs: ['dsh-mnemon'],
      version: '0.5.58',
      tools: ['mnemon_view_route', 'mnemon_view_action', 'mnemon_memory_bodies', 'mnemon_recall',
              'mnemon_related', 'mnemon_status', 'mnemon_document_search', 'mnemon_document_create',
              'mnemon_document_manage', 'mnemon_runtime_memory', 'mnemon_remember', 'mnemon_link',
              'mnemon_forget', 'mnemon_memory_body_create', 'mnemon_memory_body_update',
              'mnemon_memory_body_merge']
    }
  };
  function metaFor(key) {
    return CATALOG[key] || {
      label: key,
      desc: '新加载的插件还没有录入说明。可在 _插件勾选.md 的第二节补充包名和用途，后续再接入自动读取 package.json。',
      pkgs: [key],
      tools: []
    };
  }
  var ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<rect x="1.9" y="2.4" width="12.2" height="11.2" rx="2" stroke="currentColor" stroke-width="1.3"/>' +
    '<path d="M1.9 6.1h12.2M6.2 6.1v7.5M10.2 6.1v7.5" stroke="currentColor" stroke-width="1.1"/>' +
    '<path d="M4 4.2h1.1M8 4.2h1.1M12 4.2h.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';

  // ── 路径：优先从 app.paths.dataDir 反推外壳目录（最稳，不依赖目录名），备路用 wbRoot 拼 ──
  function resolvePaths() {
    var P = (window.app && window.app.paths) || {};
    var shell = '';
    if (P.dataDir) shell = String(P.dataDir).replace(/[\\/]+$/, '').replace(/[\\/]data$/, '');
    if (!shell && P.wbRoot) shell = String(P.wbRoot).replace(/[\\/]+$/, '') + '\\Ontology\\壳\\外壳';
    var gv = (window.app && window.app.getVersion) ? window.app.getVersion() : null;
    return Promise.resolve(gv).then(function (v) {
      var home = (v && v.customerHome) || '';
      if (!home && P.skillDir) home = String(P.skillDir).replace(/[\\/]+$/, '').replace(/[\\/]skills$/, '');
      if (!home && P.wbRoot) home = String(P.wbRoot).replace(/[\\/]+$/, '') + '\\DHS_HOME';
      if (!shell) throw new Error('拿不到外壳目录（app.paths.dataDir 与 wbRoot 都为空）');
      return {
        table:  shell + '\\scenarios\\_插件勾选.md',
        scenes: shell + '\\scenarios\\_场景身份索引.md',
        pkg:    (home || '') + '\\profiles\\web\\package.json'
      };
    });
  }
  // 主进程 kun:file:read 返回 {ok,path,text,...} 或纯字符串；统一收口，失败带原话抛出
  function readText(p) {
    if (!window.app || !window.app.file) return Promise.reject(new Error('没有 app.file 接口（这不是工作台主窗口）'));
    return window.app.file.read(p).then(function (r) {
      if (!r) throw new Error('主进程没有返回内容');
      if (r.ok === false) throw new Error(r.err || '读取被拒绝');
      var t = (typeof r === 'string') ? r : r.text;
      if (typeof t !== 'string') throw new Error('返回内容不是文本');
      return t;
    });
  }
  function writeText(p, t) {
    return window.app.file.write(p, t).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && r.err) || '写入被拒绝');
      return true;
    });
  }

  // ── 解析第三节勾选表（表头 + 数据行），并保留原文以便只替换表格块 ──
  function sectionOf(text, a, b) {
    var i = text.indexOf(a), j = text.indexOf(b, i < 0 ? 0 : i);
    if (i < 0 || j < 0) return null;
    return { start: i + a.length, end: j, body: text.slice(i + a.length, j) };
  }
  function parseTable(text) {
    var sec = sectionOf(text, '## 三、勾选表', '## 四、');
    if (!sec) throw new Error('找不到「## 三、勾选表」到「## 四、」这一段，表结构可能被改过');
    var lines = sec.body.split(/\r?\n/), rows = [], first = -1, last = -1;
    for (var i = 0; i < lines.length; i++) {
      if (/^\s*\|/.test(lines[i])) { if (first < 0) first = i; last = i; }
    }
    if (first < 0) throw new Error('第三节里没有表格行');
    for (var k = first; k <= last; k++) {
      if (!/^\s*\|/.test(lines[k])) continue;
      rows.push(lines[k].replace(/^\s*/, '').split('|').slice(1, -1).map(function (c) { return c.trim(); }));
    }
    if (rows.length < 3) throw new Error('表格行数不足（表头 / 分隔 / 数据）');
    return { sec: sec, lines: lines, first: first, last: last,
             head: rows[0], sep: rows[1], data: rows.slice(2),
             eol: /\r\n/.test(text) ? '\r\n' : '\n' };
  }
  function rebuildTable(text, T, head, data) {
    var w = head.map(function (_, i) {
      var m = Math.max(4, head[i].length);
      data.forEach(function (r) { if (r[i] && r[i].length > m) m = r[i].length; });
      return m;
    });
    function line(cells, isSep) {
      if (isSep) return '|' + w.map(function (n) { return Array(n + 1).join('-'); }).join('|') + '|';
      return '|' + w.map(function (n, i) {
        var s = (cells && cells[i]) || '';
        return ' ' + s + Array(Math.max(1, n - s.length + 1)).join(' ') + ' ';
      }).join('|') + '|';
    }
    var block = [line(head, false), line(null, true)].concat(data.map(function (r) { return line(r, false); }));
    var out = T.lines.slice(0, T.first).concat(block, T.lines.slice(T.last + 1));
    return text.slice(0, T.sec.start) + out.join(T.eol) + text.slice(T.sec.end);
  }
  // 身份索引 → [{id,name}]（第二节名册，行首是 `反引号包起来的 id）
  function parseScenes(text) {
    var out = [], re = /^\|\s*`([a-z0-9-]+)`\s*\|[^|]*\|\s*([^|]*?)\s*\|/gm, m;
    while ((m = re.exec(text))) out.push({ id: m[1], name: m[2] || m[1] });
    return out;
  }
  // package.json → bundles 数组
  function parseBundles(text) {
    var d = JSON.parse(text);
    var b = d && d.dsh && d.dsh.profile && d.dsh.profile.bundles;
    return Array.isArray(b) ? b.slice() : [];
  }
  // 第二节映射里出现过的包名 = 已登记插件
  function parseRegistered(text) {
    var sec = sectionOf(text, '## 二、列 ↔ 插件行', '## 三、');
    var s = sec ? sec.body : '', out = {}, re = /@?[a-z0-9@/.-]*dsh-[a-z0-9-]+/g, m;
    while ((m = re.exec(s))) out[m[0].replace(/^@deepseek-ai\//, '')] = 1;
    return out;
  }

  function load() {
    return resolvePaths().then(function (paths) {
      return Promise.all([readText(paths.table), readText(paths.scenes), readText(paths.pkg)]).then(function (r) {
        var T = parseTable(r[0]);
        var scenes = parseScenes(r[1]);
        var bundles = parseBundles(r[2]);
        var registered = parseRegistered(r[0]);
        var rowIds = {}; T.data.forEach(function (x) { rowIds[x[0]] = 1; });
        var poolScenes = scenes.filter(function (s) { return !rowIds[s.id]; });
        var poolPlugins = bundles.filter(function (b) {
          if (BASE.indexOf(b) >= 0) return false;
          var key = b.replace(/^@deepseek-ai\//, '');
          return !registered[b] && !registered[key];
        });
        S = { paths: paths, text: r[0], T: T, head: T.head, data: T.data,
              scenes: scenes, bundles: bundles, poolScenes: poolScenes, poolPlugins: poolPlugins,
              dirty: false };
        return S;
      });
    });
  }

  // ── 样式：每次重建（⟳ 热更新不会重载页面，旧 style 会留在 head 里）──
  function style() {
    var old = document.getElementById('tc-panel-style');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var s = document.createElement('style'); s.id = 'tc-panel-style';
    s.textContent = [
      '.modal:has(.tc-root){width:min(1080px,95vw);max-height:90vh}',
      '.tc-root{font-size:13px;color:var(--text,#e6eaf0);line-height:1.6}',
      '.tc-note{border:1px solid rgba(79,140,255,.20);background:rgba(79,140,255,.06);border-radius:10px;padding:9px 11px;margin:6px 0 10px;color:#a9b4c6;font-size:12px}',
      '.tc-note.dim{border-color:var(--border,rgba(255,255,255,.12));background:rgba(255,255,255,.02);color:#8b93a7;font-size:11px}',
      '.tc-note.warn{border-color:rgba(234,179,8,.30);background:rgba(234,179,8,.08);color:#e8c979}',
      '.tc-h{display:flex;align-items:center;gap:8px;margin:14px 0 7px;font-size:13px;font-weight:600}',
      '.tc-h .tc-cnt{font-weight:400;font-size:12px;color:#8b93a7}',
      '.tc-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;border:1px solid var(--border,rgba(255,255,255,.12));background:rgba(255,255,255,.025);margin-bottom:10px}',
      '.tc-stat{font-family:var(--mono,monospace);font-size:11px;padding:0 8px;line-height:20px;border-radius:999px;border:1px solid var(--border,rgba(255,255,255,.14));color:#9fb0c8;background:rgba(255,255,255,.03)}',
      '.tc-stat.ok{color:#9fe8c8;border-color:rgba(52,201,143,.38);background:rgba(52,201,143,.10)}',
      '.tc-stat.new{color:#f0c674;border-color:rgba(234,179,8,.40);background:rgba(234,179,8,.10)}',
      '.tc-pool{border:1px solid var(--border,rgba(255,255,255,.12));border-radius:10px;padding:8px 10px;margin:0 0 8px;background:rgba(255,255,255,.02)}',
      '.tc-pool.empty{opacity:.72}',
      '.tc-pi{display:flex;align-items:center;gap:8px;padding:5px 2px;border-bottom:1px dashed rgba(255,255,255,.07);font-size:12px}',
      '.tc-pi:last-child{border-bottom:0}',
      '.tc-pi .nm{font-family:var(--mono,monospace);color:#cfe0ff;min-width:180px}',
      '.tc-pi .src{color:#8b93a7;flex:1}',
      '.tc-pill{font-size:11px;padding:0 8px;line-height:19px;border-radius:999px;border:1px solid var(--border,rgba(255,255,255,.14));color:#8b93a7;white-space:nowrap}',
      '.tc-pill.g{color:#9fe8c8;border-color:rgba(52,201,143,.35);background:rgba(52,201,143,.10)}',
      '.tc-pill.b{color:#8b93a7;background:rgba(255,255,255,.03)}',
      '.tc-btn{appearance:none;-webkit-appearance:none;border:1px solid var(--border,rgba(255,255,255,.18));background:rgba(255,255,255,.05);color:var(--text,#e6eaf0);border-radius:999px;padding:3px 12px;font-family:var(--sans,inherit);font-size:12px;cursor:pointer;white-space:nowrap}',
      '.tc-btn:hover{filter:brightness(1.18)}',
      '.tc-btn.go{border-color:rgba(52,201,143,.45);background:rgba(52,201,143,.14);color:#b6f0d8}',
      '.tc-btn.save{border-color:rgba(79,140,255,.45);background:rgba(79,140,255,.14);color:#cfe0ff}',
      '.tc-btn[disabled]{opacity:.45;cursor:default;filter:none}',
      /* 双向冻结：表头横排粘顶部、场景列粘左侧、左上交叉格压最上层；容器必须能纵向滚，sticky 才有效 */
      '.tc-wrap{overflow:auto;max-height:min(58vh,440px);border:1px solid var(--border,rgba(255,255,255,.12));border-radius:10px}',
      '.tc-grid{border-collapse:separate;border-spacing:0;width:100%;font-size:12px}',
      '.tc-grid th,.tc-grid td{border-bottom:1px solid rgba(255,255,255,.07);border-right:1px solid rgba(255,255,255,.06);padding:6px 4px;text-align:center;white-space:nowrap}',
      '.tc-grid th{background:var(--bg-panel,#151a24);color:#a9b4c6;font-weight:500;font-size:11px;position:sticky;top:0;z-index:3;box-shadow:0 1px 0 var(--border,rgba(255,255,255,.10))}',
      '.tc-grid th:first-child,.tc-grid td:first-child{text-align:left;padding:4px 6px;position:sticky;left:0;background:var(--bg-panel,#151a24);font-family:var(--mono,monospace);color:#cfe0ff;min-width:196px;max-width:196px;box-shadow:1px 0 0 var(--border,rgba(255,255,255,.10))}',
      '.tc-grid td:first-child{z-index:2}',
      '.tc-grid th.plugin-th{min-width:166px;max-width:166px;white-space:normal;padding:0}',
      /* 行列顺序控件：↑↓ / ←→ 微调 + ⠿ 拖拽手柄；默认半透明，hover 才显形，不抢勾选格子的视觉 */
      '.tc-scenerow{display:flex;align-items:center;gap:6px;width:100%}',
      '.tc-sceneid{flex:1;overflow:hidden;text-overflow:ellipsis;font-family:var(--mono,monospace);color:#cfe0ff}',
      '.tc-thctrl{display:flex;align-items:center;justify-content:center;gap:2px;padding:3px 0 0;opacity:.8}',
      '.tc-mvbox{display:inline-flex;align-items:center;gap:1px;opacity:.8;flex:none}',
      '.tc-grid td:first-child:hover .tc-mvbox,.tc-grid th.plugin-th:hover .tc-thctrl{opacity:1}',
      '.tc-mv{appearance:none;-webkit-appearance:none;border:1px solid var(--border,rgba(255,255,255,.16));background:rgba(255,255,255,.05);color:#a9b4c6;border-radius:5px;width:18px;height:18px;line-height:14px;text-align:center;padding:0;font:inherit;font-size:11px;cursor:pointer}',
      '.tc-mv:hover:not([disabled]){border-color:rgba(79,140,255,.55);color:#cfe0ff;background:rgba(79,140,255,.14)}',
      '.tc-mv[disabled]{opacity:.3;cursor:default}',
      '.tc-grip{display:inline-flex;align-items:center;justify-content:center;width:16px;height:18px;border-radius:5px;color:#8f7bd6;cursor:grab;font-size:12px;line-height:1;user-select:none;-webkit-user-select:none}',
      '.tc-grip:active{cursor:grabbing}',
      '.tc-grip:hover{background:rgba(155,123,255,.16)}',
      '.tc-drop{outline:2px dashed rgba(79,140,255,.85)!important;outline-offset:-2px;background:rgba(79,140,255,.12)!important}',
      '.tc-thbtn{width:100%;border:0;background:transparent;color:inherit;font:inherit;padding:7px 7px 6px;cursor:pointer;text-align:center;display:flex;flex-direction:column;align-items:center;gap:2px}',
      '.tc-thbtn:hover{background:rgba(79,140,255,.13)}',
      '.tc-thname{font-weight:600;color:#cfe0ff;font-size:12px}',
      '.tc-thpkgs{font-family:var(--mono,monospace);font-size:10px;line-height:1.35;color:#93a0b6;word-break:break-all}',
      '.tc-thmore{font-size:10px;color:#8f7bd6;margin-top:1px}',
      '.tc-grid th:first-child{z-index:5;background:#1b2434}',
      '.tc-grid tr:last-child td{border-bottom:0}',
      '.tc-cell{width:100%;height:22px;border:1px solid transparent;border-radius:6px;background:transparent;color:#5b6478;cursor:pointer;font-size:13px;line-height:18px}',
      '.tc-cell:hover{border-color:rgba(79,140,255,.40);background:rgba(79,140,255,.08)}',
      '.tc-cell.on{color:#34c98f;background:rgba(52,201,143,.12);border-color:rgba(52,201,143,.30)}',
      '.tc-cell.dirty{outline:1px dashed rgba(234,179,8,.65)}',
      '.tc-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}',
      'html[data-theme="light"] .tc-note{background:#f1f5ff;border-color:rgba(37,99,235,.18);color:#4a5568}',
      'html[data-theme="light"] .tc-note.dim{background:rgba(15,23,42,.02);color:#5b6478}',
      'html[data-theme="light"] .tc-grid th{background:#eef2f9}',
      'html[data-theme="light"] .tc-grid th:first-child,html[data-theme="light"] .tc-grid td:first-child{background:#f7f9fc}',
      'html[data-theme="light"] .tc-grid th:first-child{background:#eef2f9}',
      'html[data-theme="light"] .tc-cell{color:#9aa4b4}',
      'html[data-theme="light"] .tc-mv{background:rgba(15,23,42,.05);border-color:rgba(15,23,42,.18);color:#4a5568}',
      'html[data-theme="light"] .tc-grip{color:#7c5cc7}',
      /* ── 自绘确认框：替代系统原生 window.confirm，颜色全走主题变量，与面板 / .modal 同一色系 ──
         挂 document.body 且 z-index 1100 > .modal-mask(1000)，确保盖在插件目录面板之上 */
      '.tc-cf-mask{position:fixed;inset:0;z-index:1100;display:flex;align-items:center;justify-content:center;background:rgba(5,7,12,.62);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px)}',
      '.tc-cf-box{width:min(420px,90vw);background:var(--bg-panel,#16132c);border:1px solid var(--border,#342c5e);border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.55);color:var(--text,#eeecff);font-size:13px;overflow:hidden}',
      '.tc-cf-box.wide{width:min(680px,92vw)}',
      '.tc-cf-box.wide .tc-cf-body{max-height:62vh;overflow:auto;white-space:normal}',
      '.tc-cf-head{display:flex;align-items:center;justify-content:space-between;padding:11px 15px;border-bottom:1px solid var(--border,#342c5e);font-weight:600}',
      '.tc-cf-x{width:24px;height:24px;border:0;border-radius:6px;background:transparent;color:var(--text-dim,#9b93c4);cursor:pointer;font-size:13px;line-height:1}',
      '.tc-cf-x:hover{background:var(--bg-panel-hover,#221d40);color:var(--text,#eeecff)}',
      '.tc-cf-body{padding:16px 17px 18px;white-space:pre-line;line-height:1.85;color:var(--text,#eeecff)}',
      '.tc-cf-foot{display:flex;justify-content:flex-end;gap:9px;padding:0 17px 16px}',
      '.tc-cf-btn{min-width:78px;padding:5px 15px;border-radius:999px;border:1px solid var(--border,#342c5e);background:rgba(255,255,255,.05);color:var(--text,#eeecff);font:inherit;font-size:12px;cursor:pointer}',
      '.tc-cf-btn:hover{filter:brightness(1.18)}',
      '.tc-cf-btn.ok{border-color:var(--accent,#9b7bff);background:var(--accent-soft,rgba(155,123,255,.16));color:var(--text,#eeecff)}',
      '.tc-cf-btn.ok:focus{outline:2px solid var(--accent,#9b7bff);outline-offset:1px}',
      'html[data-theme="light"] .tc-cf-box{background:#fff;border-color:#d8d3ee;color:#1f1b33}',
      'html[data-theme="light"] .tc-cf-head{border-bottom-color:#e6e1f5}',
      'html[data-theme="light"] .tc-cf-body{color:#1f1b33}',
      'html[data-theme="light"] .tc-cf-btn{background:#fff;border-color:#d8d3ee;color:#1f1b33}',
      'html[data-theme="light"] .tc-cf-btn.ok{background:#f1ecff;border-color:#9b7bff;color:#5b3bb5}'
    ].join('');
    document.head.appendChild(s);
  }
  function el(tag, cls, txt) {
    var d = document.createElement(tag); if (cls) d.className = cls;
    if (txt !== undefined) d.textContent = txt; return d;   // textContent：文案天然转义，不怕反引号/尖括号
  }
  function note(txt, cls) { return el('div', 'tc-note' + (cls ? ' ' + cls : ''), txt); }
  function stat(txt, cls) { return el('span', 'tc-stat' + (cls ? ' ' + cls : ''), txt); }

  // ── 自绘确认框：替代系统原生 window.confirm / window.alert ──
  // 颜色全部走主题变量（--bg-panel / --border / --text / --accent），与面板、与 .modal 同一色系；
  // 挂 document.body 且 z-index 1100 > .modal-mask(1000)：盖在面板之上，点遮罩也不会误触 closeModal。
  function dialogBox(text, opt, onOk) {
    opt = opt || {};
    if (!document.getElementById('tc-panel-style')) style();       // 兜底：open() 失败分支也保证有样式
    var old = document.getElementById('tc-cf-mask');
    if (old && old.parentNode) old.parentNode.removeChild(old);   // 幂等：⟳ 热更新后不留残影
    var mask = el('div', 'tc-cf-mask'); mask.id = 'tc-cf-mask';
    var box = el('div', 'tc-cf-box' + (opt.wide ? ' wide' : ''));
    var head = el('div', 'tc-cf-head');
    head.appendChild(el('span', '', opt.title || '场景 × 插件 · 插件目录'));
    var x = el('button', 'tc-cf-x', '✕'); x.title = '关闭'; x.setAttribute('aria-label', '关闭');
    head.appendChild(x);
    box.appendChild(head);
    box.appendChild(el('div', 'tc-cf-body', text));
    var foot = el('div', 'tc-cf-foot');
    var ok = el('button', 'tc-cf-btn ok', opt.okText || '确定');
    var cancel = opt.cancel === false ? null : el('button', 'tc-cf-btn', '取消');
    foot.appendChild(ok); if (cancel) foot.appendChild(cancel);
    box.appendChild(foot); mask.appendChild(box);
    document.body.appendChild(mask);
    function close(run) {
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      document.removeEventListener('keydown', onKey, true);
      if (run && typeof onOk === 'function') onOk();
    }
    // Enter 不在这里接管：ok 默认聚焦，浏览器原生即触发「确定」；Tab 到「取消」后按 Enter 才是取消。
    // 若在此强制 close(true)，会误把「取消」也当成确定。
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
    }
    ok.addEventListener('click', function () { close(true); });
    if (cancel) cancel.addEventListener('click', function () { close(false); });
    x.addEventListener('click', function () { close(false); });
    mask.addEventListener('click', function (e) { if (e.target === mask) close(false); });
    document.addEventListener('keydown', onKey, true);   // capture：抢在业务快捷键之前
    ok.focus();
  }
  function confirmBox(text, onOk) { dialogBox(text, {}, onOk); }
  function alertBox(text) { dialogBox(text, { cancel: false, okText: '知道了' }, null); }

  // ── 待加载池卡片 ──
  function poolCard(title, kind, items, rerender) {
    var box = el('div', 'tc-pool' + (items.length ? '' : ' empty'));
    var h = el('div', 'tc-h', title);
    h.appendChild(el('span', 'tc-cnt', items.length ? items.length + ' 项待加载' : '暂无待加载项'));
    // 卡片标题在盒外，先单独返回一段
    var frag = document.createDocumentFragment();
    frag.appendChild(h); frag.appendChild(box);
    if (!items.length) {
      box.appendChild(note(kind === 'p' ? '已装的能力包都已登记。以后装了新插件，这里会冒出一行，点「加载」即可进表（默认全空）。' :
                                        '身份索引里的场景都已登记。以后新建场景，这里会冒出一行，点「加载」即可进表（默认全空）。', 'dim'));
    }
    items.forEach(function (it) {
      var row = el('div', 'tc-pi');
      row.appendChild(el('span', 'nm', it.id));
      row.appendChild(el('span', 'src', it.src || ''));
      row.appendChild(el('span', 'tc-pill new', '未登记'));
      var b = el('button', 'tc-btn go', '加载');
      b.title = '只登记进勾选表，默认全空、不生效';
      b.addEventListener('click', function () { doLoad(kind, it, rerender); });
      row.appendChild(b);
      box.appendChild(row);
    });
    // 已登记清单也列出来，让人一眼看懂「池子 = 全量 − 已登记」
    var all = kind === 'p' ? S.bundles : S.scenes.map(function (x) { return x.id; });
    var shown = el('div', 'tc-pi');
    shown.appendChild(el('span', 'nm', '— 已登记 —'));
    shown.appendChild(el('span', 'src', (kind === 'p' ? 'bundles ' : '身份索引 ') + all.length + ' 条，其中 ' +
      (kind === 'p' ? BASE.length + ' 条为引擎基建、不进池' : '全部已进表')));
    shown.appendChild(el('span', 'tc-pill b', '只加不删'));
    box.appendChild(shown);
    return frag;
  }

  // ── 插件说明：点表头即可查看，不改动勾选状态 ──
  function showPluginInfo(key) {
    var m = metaFor(key);
    var scenes = S.data.filter(function (r) {
      var i = S.head.indexOf(key);
      return i > 0 && r[i] === '✓';
    }).map(function (r) { return r[0]; });
    var lines = [];
    lines.push('【' + m.label + '】');
    lines.push('表内稳定列 id：' + key);
    lines.push('');
    lines.push('插件包 / 插件行（' + m.pkgs.length + '）：');
    m.pkgs.forEach(function (p) { lines.push('· ' + p); });
    if (m.version) lines.push('版本：' + m.version);
    lines.push('');
    lines.push('说明：');
    lines.push(m.desc);
    lines.push('');
    lines.push('提供的工具（' + m.tools.length + '）：');
    if (m.tools.length) lines.push(m.tools.join('、'));
    else lines.push('尚未录入');
    lines.push('');
    lines.push('已授权场景（' + scenes.length + '）：');
    lines.push(scenes.length ? scenes.join('、') : '暂无');
    lines.push('');
    lines.push('提示：这里的“插件包 / 插件行”是能力层；下面的“工具”是该能力实际暴露给模型调用的接口。');
    dialogBox(lines.join('\n'), { title: '插件说明', okText: '关闭', cancel: false, wide: true }, null);
  }

  // ── 行列顺序调整：整行 / 整列 splice 搬移，勾选随行随列一起走 ──
  // 约定：col 索引 >= 1（第 0 列是「场景 id」，永远不动）。
  // moveRow 搬 data[from] 整行；moveCol 同时搬 head 与每一行对应格 —— 顺序改动只发生在内存，
  // 保存时 rebuildTable 会按当前 head/data 顺序重写整张第三节表格，顺序因此自动落盘。
  var dragState = null;   // { kind:'row'|'col', from:number }
  function moveRow(from, to) {
    if (!S || from === to) return false;
    if (from < 0 || to < 0 || from >= S.data.length || to >= S.data.length) return false;
    var row = S.data.splice(from, 1)[0];
    S.data.splice(to, 0, row);
    S.dirty = true;
    return true;
  }
  function moveCol(from, to) {
    if (!S || from === to || from < 1 || to < 1) return false;
    if (from >= S.head.length || to >= S.head.length) return false;
    var h = S.head.splice(from, 1)[0];
    S.head.splice(to, 0, h);
    S.data.forEach(function (r) {
      var c = r.splice(from, 1)[0];
      r.splice(to, 0, c === undefined ? '' : c);
    });
    S.dirty = true;
    return true;
  }
  function clearDropMarks() {
    var ns = document.querySelectorAll('.tc-drop');
    for (var i = 0; i < ns.length; i++) ns[i].classList.remove('tc-drop');
  }
  // 一组「↑↓ / ←→」微调按钮 + 拖拽手柄（点按钮一次挪一格，拖手柄可跨多格）
  function moveCtrls(kind, index, count, rerender) {
    var box = el('span', 'tc-mvbox');
    var b1 = el('button', 'tc-mv', kind === 'row' ? '↑' : '←');
    var b2 = el('button', 'tc-mv', kind === 'row' ? '↓' : '→');
    b1.type = 'button'; b2.type = 'button';
    b1.title = kind === 'row' ? '上移一行（整行连同勾选一起搬）' : '左移一列（整列连同勾选一起搬）';
    b2.title = kind === 'row' ? '下移一行（整行连同勾选一起搬）' : '右移一列（整列连同勾选一起搬）';
    var minIdx = kind === 'row' ? 0 : 1;   // 第 0 列是「场景 id」，插件列最左只能到 1
    b1.disabled = index === minIdx;
    b2.disabled = index === count - 1;
    b1.addEventListener('click', function (e) {
      e.stopPropagation();
      if (kind === 'row' ? moveRow(index, index - 1) : moveCol(index, index - 1)) rerender();
    });
    b2.addEventListener('click', function (e) {
      e.stopPropagation();
      if (kind === 'row' ? moveRow(index, index + 1) : moveCol(index, index + 1)) rerender();
    });
    box.appendChild(b1); box.appendChild(b2);
    var grip = el('span', 'tc-grip', '⠿');
    grip.title = kind === 'row' ? '按住拖动，把这一整行（含勾选）拖到目标位置' : '按住拖动，把这一整列（含勾选）拖到目标位置';
    grip.setAttribute('draggable', 'true');
    grip.addEventListener('dragstart', function (e) {
      dragState = { kind: kind, from: index };
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', kind + ':' + index); } catch (_) {}
      }
      e.stopPropagation();
    });
    grip.addEventListener('dragend', function () {
      // 兜底：个别环境（自动化拖拽、某些输入法 / 触控板）只发 dragend 不发 drop。
      // 按最后悬停的目标补一次搬移，保证「拖了就一定生效」；正常 drop 已清空 dragState，不会重复。
      if (dragState && dragState.last !== undefined && dragState.last !== dragState.from) {
        var k = dragState.kind, f = dragState.from, t = dragState.last;
        dragState = null; clearDropMarks();
        if (k === 'row' ? moveRow(f, t) : moveCol(f, t)) setTimeout(rerender, 0);
      } else {
        dragState = null; clearDropMarks();
      }
    });
    box.appendChild(grip);
    return box;
  }
  // 把 th / td 变成放置目标；落到哪个索引就插到哪个位置
  function dropTarget(node, kind, index, rerender) {
    node.addEventListener('dragover', function (e) {
      if (!dragState || dragState.kind !== kind || dragState.from === index) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      dragState.last = index;      // 记下最后悬停的目标，供 dragend 兜底
      node.classList.add('tc-drop');
    });
    node.addEventListener('dragleave', function () { node.classList.remove('tc-drop'); });
    node.addEventListener('drop', function (e) {
      if (!dragState || dragState.kind !== kind) return;
      e.preventDefault(); e.stopPropagation();
      var from = dragState.from;
      clearDropMarks(); dragState = null;
      // 延后一帧再重绘：drop 处理里若立刻把源 / 目标 DOM 全换掉，浏览器原生拖拽序列
      // （dragend）与自动化工具的拖放都可能被中断。数据已同步改好，重绘晚一帧无感。
      if (kind === 'row' ? moveRow(from, index) : moveCol(from, index)) {
        setTimeout(rerender, 0);
      }
    });
  }

  // ── 勾选网格 ──
  function grid(rerender) {
    var wrap = el('div', 'tc-wrap');
    var t = el('table', 'tc-grid');
    var thead = el('thead'), hr = el('tr');
    S.head.forEach(function (h, i) {
      var th = el('th');
      if (i === 0) { th.textContent = h; th.title = '场景 id（此列不参与排序）'; }
      else {
        th.className = 'plugin-th';
        var ctrl = el('div', 'tc-thctrl');
        ctrl.appendChild(moveCtrls('col', i, S.head.length, rerender));
        th.appendChild(ctrl);
        var m = metaFor(h);
        var names = m.pkgs.map(function (p) { return p.replace(/^@deepseek-ai\//, ''); });
        var shown = names.length > 2 ? names.slice(0, 2).join(' + ') + ' +' + (names.length - 2) : names.join(' + ');
        var b = el('button', 'tc-thbtn');
        b.type = 'button';
        b.title = '点击查看完整包名、用途、工具清单与已授权场景';
        b.appendChild(el('span', 'tc-thname', m.label));
        b.appendChild(el('span', 'tc-thpkgs', shown));
        b.appendChild(el('span', 'tc-thmore', 'ⓘ 插件说明'));
        b.addEventListener('click', function () { showPluginInfo(h); });
        th.appendChild(b);
        dropTarget(th, 'col', i, rerender);
      }
      hr.appendChild(th);
    });
    thead.appendChild(hr); t.appendChild(thead);
    var tb = el('tbody');
    S.data.forEach(function (row, ri) {
      var tr = el('tr');
      S.head.forEach(function (_, ci) {
        var td = el('td');
        if (ci === 0) {
          var rw = el('div', 'tc-scenerow');
          rw.appendChild(el('span', 'tc-sceneid', row[0]));
          rw.appendChild(moveCtrls('row', ri, S.data.length, rerender));
          td.appendChild(rw);
          td.title = row[0];
          dropTarget(td, 'row', ri, rerender);
        }
        else {
          var on = row[ci] === '✓';
          var c = el('button', 'tc-cell' + (on ? ' on' : ''), on ? '✓' : '·');
          c.title = row[0] + ' × ' + S.head[ci] + '：' + (on ? '已勾，点一下取消' : '未勾，点一下勾上');
          c.addEventListener('click', function () {
            S.data[ri][ci] = on ? '' : '✓';
            S.dirty = true;
            c.className = 'tc-cell' + (on ? '' : ' on') + ' dirty';
            c.textContent = on ? '·' : '✓';
            on = !on;
            rerender();
          });
          td.appendChild(c);
        }
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    t.appendChild(tb); wrap.appendChild(t);
    return wrap;
  }

  // ── 落盘：保存勾选 / 加载新项（都只改勾选表这一个文件）──
  function persist(newText, msg, rerender) {
    return writeText(S.paths.table, newText).then(function () {
      return load();
    }).then(function () {
      lastMsg = msg;
      rerender();
    }).catch(function (e) { lastMsg = '⚠ 写入失败：' + (e && e.message ? e.message : e); rerender(); });
  }
  function saveChecks(rerender) {
    var txt = rebuildTable(S.text, S.T, S.head, S.data);
    confirmBox('把勾选与行列顺序写回 _插件勾选.md？\n\n' +
      '只改这一张表（正本）：✓ 勾选、场景行顺序、插件列顺序一并保存；不动引擎配置、不重启。\n' +
      '生效还需之后跑 插件分档.mjs --apply。',
      function () { persist(txt, '✅ 勾选与顺序已写入正本。记住：加载＝登记、勾选＝授权，生效还要 apply + 重启 + 换绑。', rerender); });
  }
  function doLoad(kind, it, rerender) {
    var isP = kind === 'p', what = isP ? '插件「' + it.id + '」' : '场景「' + it.id + '」';
    confirmBox('加载 ' + what + ' 到插件目录？\n\n' +
      (isP ? '在勾选表加 1 列（第二节补一行映射）' : '在勾选表加 1 行') + '，全表默认留空、不勾。\n' +
      '只登记，不生效；也不改引擎配置、不重启。', function () { doLoadApply(kind, it, rerender); });
  }
  function doLoadApply(kind, it, rerender) {
    var isP = kind === 'p', what = isP ? '插件「' + it.id + '」' : '场景「' + it.id + '」';
    var T = parseTable(S.text);
    var head = T.head.slice(), data = T.data.map(function (r) { return r.slice(); });
    var col = '';
    if (isP) {
      col = it.id.replace(/^@deepseek-ai\//, '').replace(/^dsh-/, '');
      head.push(col);
      data.forEach(function (r) { r.push(''); });
    } else {
      var nr = [it.id]; while (nr.length < head.length) nr.push('');
      data.push(nr);
    }
    // ⚠ 顺序要紧：先基于「原文本 + 原 T.sec 偏移」重建表格，再往第二节插映射行。
    //    若先插第二节再 rebuild，T.sec 的 start/end 已失效，会把表格切到错误位置。
    var txt = rebuildTable(S.text, T, head, data);
    if (isP) {
      var sec = sectionOf(txt, '## 二、列 ↔ 插件行', '## 三、');
      if (sec) {
        var ls = sec.body.split(/\r?\n/), lastBar = -1;
        for (var q = 0; q < ls.length; q++) if (/^\s*\|/.test(ls[q])) lastBar = q;
        if (lastBar >= 0) {
          ls.splice(lastBar + 1, 0,
            '| `' + col + '` | ' + col + ' | `' + it.id + '` | 待实测（加载后跑一次会话确认） | 新加载插件，待补用途 |');
          txt = txt.slice(0, sec.start) + ls.join(/\r\n/.test(txt) ? '\r\n' : '\n') + txt.slice(sec.end);
        }
      }
    }
    persist(txt, '✅ 已登记 ' + what + '（默认全空、未勾）。接着勾需要的格子，再保存。', rerender);
  }

  function open() {
    if (typeof window.openModal !== 'function') { alertBox('弹窗组件未就绪，稍后再试。'); return; }
    window.openModal('场景 × 插件 · 插件目录（已退休）', function (body) {
      style();
      var root = el('div', 'tc-root'); body.appendChild(root);
      function render() {
        // 每次重绘都重建网格，先把滚动位置记下来，重建后原样还回去。
        // 否则在右侧点一下「→」或拖完一次，整表会跳回最左，顺序根本没法连续调。
        var prev = root.querySelector('.tc-wrap');
        var keepLeft = prev ? prev.scrollLeft : 0, keepTop = prev ? prev.scrollTop : 0;
        root.innerHTML = '';
        root.appendChild(note('【已退休 · 2026-12-04 15:18，MD 确认】本面板与 _插件勾选.md、插件分档.mjs 已被 @daweifu/capability-menu 0.3.0 取代，停止维护。' +
          '⛔ 不要再按本面板修改勾选表、生成 preset 或 apply；以下界面与按钮仅留作历史展示。', 'warn'));
        root.appendChild(note('【历史说明】唯一正本 = scenarios\\_插件勾选.md。本面板只读写这一张表。' +
          '所有插件一律进这张表逐场景勾，没有「全局共享 / 只读」例外：某列 11 行全勾＝全局用，只勾一格＝只在那个场景用；' +
          '「全局」是勾出来的结果，不是插件自带的类别。' +
          '表头显示插件真实包名与用途；正本保留 shell+fs 等短列 id 作为稳定键，点表头看完整说明。' +
          '场景行可按 ↑↓ 或拖 ⠿ 上下调序，插件列可按 ←→ 或拖 ⠿ 左右调序，整行 / 整列连同勾选一起搬，点「保存勾选 / 顺序」写回正本。' +
          '「加载」把新插件/新场景登记进表（默认全空）→「勾选」授权 →「apply + 重启 + 换绑」才生效；后两步本面板不做，不会偷偷动引擎。'));
        if (lastMsg) root.appendChild(note(lastMsg, lastMsg.indexOf('失败') >= 0 ? 'warn' : ''));
        if (!S) { root.appendChild(note('正在读取…', 'dim')); return; }

        var bar = el('div', 'tc-bar');
        bar.appendChild(stat('场景 ' + S.data.length, 'ok'));
        bar.appendChild(stat('插件列 ' + (S.head.length - 1), 'ok'));
        bar.appendChild(stat('已勾 ' + S.data.reduce(function (n, r) { return n + r.filter(function (c) { return c === '✓'; }).length; }, 0) + ' 格'));
        bar.appendChild(stat('待加载 ' + (S.poolPlugins.length + S.poolScenes.length),
                             (S.poolPlugins.length + S.poolScenes.length) ? 'new' : 'ok'));
        if (S.dirty) bar.appendChild(stat('有未保存的改动', 'new'));
        var rs = el('button', 'tc-btn', '重新扫描');
        rs.title = '重新读三个清单，刷新待加载池';
        rs.addEventListener('click', function () { lastMsg = ''; load().then(render).catch(fail); });
        bar.appendChild(rs);
        root.appendChild(bar);

        root.appendChild(poolCard('待加载 · 插件', 'p', S.poolPlugins.map(function (b) {
          return { id: b, src: 'profiles\\web\\package.json → dsh.profile.bundles' };
        }), render));
        root.appendChild(poolCard('待加载 · 场景', 's', S.poolScenes, render));

        var h = el('div', 'tc-h', '勾选表');
        h.appendChild(el('span', 'tc-cnt', '场景列和插件表头已冻结，左右/上下拖动都能对照；点格子切换 ✓ / 空，点表头看说明；' +
          '场景行用 ↑↓ 或拖 ⠿ 调序、插件列用 ←→ 或拖 ⠿ 调序，勾选跟着整行整列一起走，改完点「保存勾选 / 顺序」'));
        root.appendChild(h);
        var gw = grid(render);
        root.appendChild(gw);
        gw.scrollLeft = keepLeft; gw.scrollTop = keepTop;

        var foot = el('div', 'tc-foot');
        var sv = el('button', 'tc-btn save', '保存勾选 / 顺序');
        sv.disabled = !S.dirty;
        sv.addEventListener('click', function () { saveChecks(render); });
        foot.appendChild(sv);
        var rf = el('button', 'tc-btn', '⟳ 刷新界面');
        rf.addEventListener('click', function () { var b = document.getElementById('btn-refresh'); if (b) b.click(); else location.reload(); });
        foot.appendChild(rf);
        root.appendChild(foot);
        root.appendChild(note('写入位置：' + S.paths.table + '　｜　加载只登记、勾选只授权；生效要跑 插件分档.mjs --apply + 重启引擎 + 只给勾改了的场景建会话换绑。' +
          '　行列顺序也随「保存勾选 / 顺序」一起写回第三节表格（生成器按稳定列 id 展开，不依赖列顺序）。' +
          '　只加不删：bundle 卸载 / 场景删除时，表的列或行不会自动消失（那格可能有人勾过），标「已失效」待人确认。', 'dim'));
      }
      function fail(e) {
        lastMsg = '⚠ 读不到清单：' + (e && e.message ? e.message : e);
        style(); root.innerHTML = ''; root.appendChild(note(lastMsg, 'warn'));
        root.appendChild(note('需要三份文件：scenarios\\_插件勾选.md、scenarios\\_场景身份索引.md、DSH_HOME\\profiles\\web\\package.json', 'dim'));
      }
      render();
      load().then(render).catch(fail);
    });
  }

  function mount() {
    if (document.getElementById(ID)) return;                       // 幂等
    var grp = document.getElementById('tb-group-ext');
    var ref = document.getElementById('btn-tools') || document.querySelector('.titlebar-controls');
    if (!ref || !ref.parentNode) return;
    var b = document.createElement('button');
    b.className = 'tb-btn tb-tools'; b.id = ID;
    b.setAttribute('aria-label', '插件目录');
    b.title = '插件目录：场景 × 插件 勾选 / 加载新插件与新场景';
    b.innerHTML = ICON;
    b.addEventListener('click', open);
    (grp || ref.parentNode).appendChild(b);                      // 收进扩展胶囊，排在 4 个图标后面
    style();
  }
  try { mount(); } catch (e) { if (window.console) console.warn('[plugin-catalog] 按钮挂载失败', e); }
  window.__dshPluginCatalog = { open: open, mount: mount, load: load };

  /* 每次点 ⟳ 本文件重新执行：按钮上绑的仍是旧闭包 ⇒ 整个换新（与 mcp-panel 同样的处理） */
  (function () {
    try {
      var old = document.getElementById(ID);
      if (!old || !old.parentNode) return;
      old.parentNode.removeChild(old);
      window.__dshPluginCatalog.mount();
    } catch (e) {}
  })();
})();
