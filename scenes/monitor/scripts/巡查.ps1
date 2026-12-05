<#
 巡查.ps1 — 监视场景的只读巡检脚本（Windows PowerShell 5.1）
 只读：除 Work Setting\监视\巡查\ 与 判例\指纹.jsonl 外不写任何文件。
 上报：有新增差异或漏跑时，派单给命令台（不加 -ForceReport 时同批差异不重复报）。
 禁止 PS7-only 语法（?? / ?: / -Parallel / Join-String / -AsByteStream）。
#>
param(
  [string]$DshHome = "<WORKBENCH>\DHS_HOME",
  [string]$JiaDiDir = "",
  [string]$OutDir = "",
  [string]$NodeExe = "",
  [string]$ShellDir = "",
  [switch]$WithFenZhen,
  [switch]$ForceReport,
  [int]$StaleHours = 36
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$script:Writes = New-Object System.Collections.ArrayList
$script:Items = New-Object System.Collections.ArrayList
$script:Diffs = New-Object System.Collections.ArrayList
$script:Skips = New-Object System.Collections.ArrayList

if ([string]::IsNullOrEmpty($JiaDiDir)) { $JiaDiDir = Join-Path (Split-Path $DshHome -Parent) "Work Setting\本地电脑\家底" }
if ([string]::IsNullOrEmpty($OutDir))   { $OutDir = Join-Path (Split-Path $DshHome -Parent) "Work Setting\监视\巡查" }
if ([string]::IsNullOrEmpty($ShellDir)) { $ShellDir = Join-Path (Split-Path $DshHome -Parent) "Ontology\壳" }
$WebDir = Join-Path $ShellDir "外壳"

# 家底属「本地电脑」，P1 未搬：给的新根没有家底文件时回落旧根（搬完自动走新根）
if (-not (Test-Path (Join-Path $JiaDiDir "本机配置.md"))) {
  $jiaOld = Join-Path (Split-Path $DshHome -Parent) "Work Setting\本地电脑\家底"
  if (Test-Path (Join-Path $jiaOld "本机配置.md")) { $JiaDiDir = $jiaOld }
}

function Write-Utf8([string]$path, [string]$text) {
  $dir = Split-Path $path -Parent
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $enc = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($path, $text, $enc)
  [void]$script:Writes.Add($path)
}

function Resolve-Node([string]$hint) {
  if (-not [string]::IsNullOrEmpty($hint) -and (Test-Path $hint)) { return $hint }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -ne $null -and $cmd.Source) { return $cmd.Source }
  $cands = @("%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe","$env:USERPROFILE\tools\node-v24.22.3-win-x64\node.exe")
  foreach ($c in $cands) { if (Test-Path $c) { return $c } }
  return $null
}

function Sha1([string]$s) {
  $sha = [System.Security.Cryptography.SHA1]::Create()
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($s)
  $hash = $sha.ComputeHash($bytes)
  $sb = New-Object System.Text.StringBuilder
  foreach ($b in $hash) { [void]$sb.Append($b.ToString("x2")) }
  return $sb.ToString()
}

function Add-Item([string]$id, [string]$cat, [string]$status, [string]$record, [string]$actual) {
  [void]$script:Items.Add(@{ id = $id; cat = $cat; status = $status; record = $record; actual = $actual })
}
function Add-Diff([string]$cat, [string]$obj, [string]$record, [string]$actual, [string]$ev, [string]$who) {
  $fp = Sha1 ($cat + "|" + $obj + "|" + $record + "|" + $actual)
  [void]$script:Diffs.Add(@{ cat = $cat; obj = $obj; record = $record; actual = $actual; ev = $ev; who = $who; fp = $fp })
}
function Add-Skip([string]$what, [string]$why) { [void]$script:Skips.Add(@{ what = $what; why = $why }) }

function Read-Text([string]$p) {
  if (-not (Test-Path $p)) { return $null }
  return [IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
}

# ---------- 0. 心跳开始 ----------
$started = (Get-Date).ToString("yyyy-MM-ddTHH:mm:sszzz")
$hbPath = Join-Path $OutDir ".心跳.json"
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
$prevHb = $null
if (Test-Path $hbPath) { try { $prevHb = (Read-Text $hbPath) | ConvertFrom-Json } catch { $prevHb = $null } }

# ---------- 1. 解析家底 ----------
$cfg = Read-Text (Join-Path $JiaDiDir "本机配置.md")
$sw  = Read-Text (Join-Path $JiaDiDir "软件清单.md")
$rec = @{ cpuName = ""; cores = 0; threads = 0; memBytes = [int64]0; vols = @{}; osBuild = ""; host = ""; engine = ""; skillList = @(); sceneCount = 0 }

if ($null -eq $cfg) { Add-Skip "家底·本机配置" ("文件不存在：" + (Join-Path $JiaDiDir "本机配置.md")) }
else {
  $m = [regex]::Match($cfg, "\|\s*型号\s*\|\s*([^|]+?)\s*\|")
  if ($m.Success) { $rec.cpuName = $m.Groups[1].Value.Trim() }
  $m = [regex]::Match($cfg, "\|\s*核心\s*/\s*线程\s*\|\s*(\d+)\s*核\s*/\s*(\d+)\s*线程")
  if ($m.Success) { $rec.cores = [int]$m.Groups[1].Value; $rec.threads = [int]$m.Groups[2].Value }
  $m = [regex]::Match($cfg, "TotalPhysicalMemory[^0-9]*([\d,]+)\s*B")
  if ($m.Success) { $rec.memBytes = [int64]($m.Groups[1].Value -replace ",", "") }
  foreach ($mm in [regex]::Matches($cfg, "\|\s*([A-Z]):\s*\|[^|\r\n]*\|[^|\r\n]*\|\s*([\d,]+)\s*B")) {
    $rec.vols[$mm.Groups[1].Value] = [int64]($mm.Groups[2].Value -replace ",", "")
  }
  $m = [regex]::Match($cfg, "\|\s*版本\s*\|\s*([\d.]+)\s*（Build\s*(\d+)）")
  if ($m.Success) { $rec.osBuild = $m.Groups[2].Value }
  $m = [regex]::Match($cfg, "主机名：\*\*([^*]+)\*\*")
  if ($m.Success) { $rec.host = $m.Groups[1].Value.Trim() }
}

if ($null -eq $sw) { Add-Skip "家底·软件清单" ("文件不存在：" + (Join-Path $JiaDiDir "软件清单.md")) }
else {
  $m = [regex]::Match($sw, "\|\s*DSH 引擎\s*\|\s*([^|（(]+)")
  if ($m.Success) { $rec.engine = $m.Groups[1].Value.Trim() }
  $m = [regex]::Match($sw, "## 五、[\s\S]*?\r?\n\r?\n([^\r\n]+)")
  if ($m.Success) {
    $rec.skillList = @($m.Groups[1].Value.Trim().Split("·") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
  }
  # 场景数：三种写法都认 ——「（N 个场景」/「场景数以…＝N」/「场景数：N」
  $m = [regex]::Match($sw, "（(\d+)\s*个场景")
  if (-not $m.Success) { $m = [regex]::Match($sw, "场景数以[^）\r\n]{0,80}?[=＝]\s*(\d+)") }
  if (-not $m.Success) { $m = [regex]::Match($sw, "场景数\s*[:：]\s*(\d+)") }
  if ($m.Success) { $rec.sceneCount = [int]$m.Groups[1].Value }
}

# ---------- 2. 拿实况 ----------
$node = Resolve-Node $NodeExe
if ($node -eq $null) { Add-Skip "node 解释器" "Get-Command node 与两个候选路径都取不到；依赖 node 的项全部未覆盖" }

$actVols = @{}
try {
  # 只算本地固定盘（DriveType=Fixed=3）：CD-ROM / U 盘 / 虚拟光驱不算「盘符集合」。
  # 2026-11-25 09:13 单第 1 条假红：F: 是 CD-ROM（HonorSuite 虚拟光盘，7 MB），被当成新盘符报差异。
  Get-Volume | Where-Object { $_.DriveLetter -and $_.DriveType -eq 'Fixed' } | ForEach-Object { $actVols[[string]$_.DriveLetter] = [int64]$_.Size }
} catch { Add-Skip "Get-Volume" ("取数失败：" + $_.Exception.Message) }

$actCpu = $null
try { $actCpu = Get-CimInstance Win32_Processor | Select-Object -First 1 } catch { Add-Skip "Win32_Processor" ("取数失败：" + $_.Exception.Message) }

$actMem = [int64]0
try { $actMem = [int64](Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory } catch { Add-Skip "Win32_ComputerSystem" ("取数失败：" + $_.Exception.Message) }

$actBuild = ""
try { $actBuild = [string](Get-CimInstance Win32_OperatingSystem).BuildNumber } catch { Add-Skip "Win32_OperatingSystem" ("取数失败：" + $_.Exception.Message) }

$actHost = ""
try { $actHost = [System.Net.Dns]::GetHostName() } catch { }
if ([string]::IsNullOrWhiteSpace($actHost)) { $actHost = $env:COMPUTERNAME }

# ---------- 3. 逐项比对 ----------
$recLetters = @($rec.vols.Keys | Sort-Object)
$actLetters = @($actVols.Keys | Sort-Object)
$s1 = ($recLetters -join ",")
$s2 = ($actLetters -join ",")
if ($recLetters.Count -gt 0 -and $actLetters.Count -gt 0) {
  if ($s1 -ne $s2) { Add-Diff "本机·盘符集合" "盘符" $s1 $s2 "Get-Volume DriveLetter (DriveType=Fixed)" "本地电脑"; Add-Item "盘符集合" "本机" "diff" $s1 $s2 }
  else { Add-Item "盘符集合" "本机" "ok" $s1 $s2 }
} else { Add-Skip "盘符集合" "家底或实况有一边为空" }

$volOk = 0; $volDiff = 0
foreach ($k in $recLetters) {
  if ($actVols.ContainsKey($k)) {
    if ([int64]$rec.vols[$k] -ne [int64]$actVols[$k]) {
      $volDiff++
      Add-Diff "本机·盘容量" ($k + ":") ([string]$rec.vols[$k]) ([string]$actVols[$k]) "Get-Volume Size" "本地电脑"
    } else { $volOk++ }
  }
}
if ($volDiff -gt 0) { Add-Item "每盘总容量" "本机" "diff" ("一致 " + $volOk + " 盘") ("不符 " + $volDiff + " 盘") }
elseif ($volOk -gt 0) { Add-Item "每盘总容量" "本机" "ok" ($volOk.ToString() + " 盘") ($volOk.ToString() + " 盘") }
else { Add-Skip "每盘总容量" "没有可比项" }

if ($rec.cpuName -ne "" -and $actCpu -ne $null) {
  $aName = [string]$actCpu.Name; $aCores = [int]$actCpu.NumberOfCores; $aThreads = [int]$actCpu.NumberOfLogicalProcessors
  if ($rec.cpuName -ne $aName) { Add-Diff "本机·CPU" "型号" $rec.cpuName $aName "Win32_Processor.Name" "本地电脑" }
  if ($rec.cores -gt 0 -and $rec.cores -ne $aCores) { Add-Diff "本机·CPU" "核心" ([string]$rec.cores) ([string]$aCores) "Win32_Processor.NumberOfCores" "本地电脑" }
  if ($rec.threads -gt 0 -and $rec.threads -ne $aThreads) { Add-Diff "本机·CPU" "线程" ([string]$rec.threads) ([string]$aThreads) "Win32_Processor.NumberOfLogicalProcessors" "本地电脑" }
  Add-Item "CPU" "本机" "ok" ($rec.cpuName + " / " + $rec.cores + "C" + $rec.threads + "T") ($aName + " / " + $aCores + "C" + $aThreads + "T")
} else { Add-Skip "CPU" "家底或实况有一边取不到" }

if ($rec.memBytes -gt 0 -and $actMem -gt 0) {
  if ($rec.memBytes -ne $actMem) { Add-Diff "本机·内存" "TotalPhysicalMemory" ([string]$rec.memBytes) ([string]$actMem) "Win32_ComputerSystem.TotalPhysicalMemory" "本地电脑"; Add-Item "内存容量" "本机" "diff" ([string]$rec.memBytes) ([string]$actMem) }
  else { Add-Item "内存容量" "本机" "ok" ([string]$rec.memBytes) ([string]$actMem) }
} else { Add-Skip "内存容量" "家底或实况有一边取不到" }

if ($rec.osBuild -ne "" -and $actBuild -ne "") {
  if ($rec.osBuild -ne $actBuild) { Add-Diff "本机·系统版本" "BuildNumber" $rec.osBuild $actBuild "Win32_OperatingSystem.BuildNumber" "本地电脑" }
  else { Add-Item "系统版本" "本机" "ok" $rec.osBuild $actBuild }
} else { Add-Skip "系统版本" "家底或实况有一边取不到" }

if ($rec.host -ne "" -and -not [string]::IsNullOrWhiteSpace($actHost)) {
  if ($rec.host -ne $actHost) { Add-Diff "本机·主机名" "hostname" $rec.host $actHost "env:COMPUTERNAME" "本地电脑" }
  else { Add-Item "主机名" "本机" "ok" $rec.host $actHost }
}

$actEngine = ""
try { $v = & dsh --version 2>$null; if ($v) { $actEngine = ([string]$v).Trim() } } catch { $actEngine = "" }
if ($rec.engine -ne "" -and $actEngine -ne "") {
  if ($rec.engine -ne $actEngine) { Add-Diff "软件·引擎版本" "dsh --version" $rec.engine $actEngine "dsh --version" "本地电脑" }
  else { Add-Item "引擎版本" "软件" "ok" $rec.engine $actEngine }
} else { Add-Skip "引擎版本" "dsh 命令取不到（PATH 精简或未安装），不猜" }

$extNames = @("node", "python", "git", "ffmpeg", "pandoc")
foreach ($k in $extNames) {
  $c = Get-Command $k -ErrorAction SilentlyContinue
  $has = ($c -ne $null)
  $linePattern = "\|\s*" + [regex]::Escape($k) + "\s*\|\s*([^|]+)\|"
  $lineM = [regex]::Match($sw, $linePattern)
  if ($lineM.Success) {
    $recVal = $lineM.Groups[1].Value.Trim()
    $recNone = ($recVal -match "^\*\*无\*\*|^无$")
    if ($recNone -and $has) { Add-Diff "软件·外部" $k "无" "存在" ("Get-Command " + $k) "本地电脑" }
    else { Add-Item ("外部软件 " + $k) "软件" "ok" $recVal ("存在=" + $has) }
  } else { Add-Skip ("外部软件 " + $k) "家底没有点名这一项" }
}

try {
  $keys = @()
  $keys += Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue
  $keys += Get-ItemProperty "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue
  Add-Item "注册表 Uninstall 可读" "软件" "ok" ("键数=" + $keys.Count) ("键数=" + $keys.Count)
} catch { Add-Skip "注册表 Uninstall" ("读取失败：" + $_.Exception.Message) }

Add-Skip "profile bundles" "第一版不判（声明范围与实装不同，见方案）"

$skillsDir = Join-Path $DshHome "skills"
$actSkills = @()
if (Test-Path $skillsDir) {
  $actSkills = @(Get-ChildItem $skillsDir -Directory | Where-Object { Test-Path (Join-Path $_.FullName "SKILL.md") } | ForEach-Object { $_.Name })
}
# 2026-12-02 归一化-1：11 张卡搬进 Work Setting\<场景名>\技能\ —— 目录名是「技能」，
# 得用 外壳\scenarios\<id>.json 的 name 字段反查回场景 id，否则对照表/家底会报 11 条假差异。
$wsRootSkill = Join-Path (Split-Path $DshHome -Parent) "Work Setting"
$skillNameToId = @{}
foreach ($jf in (Get-ChildItem (Join-Path $WebDir "scenarios") -Filter "*.json" -File -ErrorAction SilentlyContinue)) {
  try {
    $jo = Get-Content $jf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($jo.name) { $skillNameToId[[string]$jo.name] = $jf.BaseName }
  } catch { }
}
if (Test-Path $wsRootSkill) {
  foreach ($sd in (Get-ChildItem $wsRootSkill -Directory -ErrorAction SilentlyContinue)) {
    if (Test-Path (Join-Path $sd.FullName "技能\SKILL.md")) {
      $sid = $skillNameToId[[string]$sd.Name]
      if (-not $sid) { $sid = $sd.Name }
      $actSkills += $sid
    }
  }
}
$actSkills = @($actSkills | Sort-Object -Unique)
$dupText = Read-Text (Join-Path $skillsDir "_技能目录对照.md")
$dupList = @()
if ($dupText -ne $null) {
  foreach ($mm in [regex]::Matches($dupText, "^\|\s*[\x60]?([a-z][a-z0-9-]*)[\x60]?\s*\|", [System.Text.RegularExpressions.RegexOptions]::Multiline)) {
    $dupList += $mm.Groups[1].Value
  }
  $dupList = @($dupList | Sort-Object -Unique)
}
if ($dupList.Count -gt 0 -and $actSkills.Count -gt 0) {
  $onlyRec = @($dupList | Where-Object { $actSkills -notcontains $_ })
  $onlyAct = @($actSkills | Where-Object { $dupList -notcontains $_ })
  if ($onlyRec.Count -eq 0 -and $onlyAct.Count -eq 0) { Add-Item "技能目录↔对照表" "结构" "ok" ("对照表 " + $dupList.Count) ("skills " + $actSkills.Count) }
  else {
    if ($onlyRec.Count -gt 0) { Add-Diff "结构·技能目录" "对照表多出" ($onlyRec -join ",") "skills 里没有" "读 _技能目录对照.md 与 skills" "命令层" }
    if ($onlyAct.Count -gt 0) { Add-Diff "结构·技能目录" "对照表缺失" "无" ($onlyAct -join ",") "读 _技能目录对照.md 与 skills" "命令层" }
    Add-Item "技能目录↔对照表" "结构" "diff" ("对照表 " + $dupList.Count) ("skills " + $actSkills.Count)
  }
} else { Add-Skip "技能目录↔对照表" "对照表或 skills 取不到" }

if ($rec.skillList.Count -gt 0 -and $actSkills.Count -gt 0) {
  $diffBefore = $script:Diffs.Count
  $s5Only = @($rec.skillList | Where-Object { $actSkills -notcontains $_ })
  $s5Miss = @($actSkills | Where-Object { $rec.skillList -notcontains $_ })
  foreach ($x in $s5Only) {
    if ($x -like "command-*") { Add-Diff "家底·技能卡清单" $x "§五 把它当成一张技能卡" "它是主卡的参考文件，不是技能目录" "读 skills 目录与对照表" "本地电脑" }
    else { Add-Diff "家底·技能卡清单" $x "§五 列了它" "skills 里没有这个目录" "Get-ChildItem skills -Directory" "本地电脑" }
  }
  foreach ($x in $s5Miss) {
    Add-Diff "家底·技能卡清单" $x "§五 未列这张卡" ("Work Setting\ 或 skills\ 里有 " + $x + " 的 SKILL.md") "Get-ChildItem skills -Directory" "本地电脑"
  }
  $s5Diff = $script:Diffs.Count - $diffBefore
  if ($rec.sceneCount -gt 0) {
    $sceneDirs = @(Get-ChildItem (Join-Path (Split-Path $DshHome -Parent) "Work Setting") -Directory -ErrorAction SilentlyContinue)   # 2026-12-02 归一化-2：场景=workspace 目录
    if ($rec.sceneCount -ne $sceneDirs.Count) { Add-Diff "家底·技能卡清单" "场景数" ("§五 写 " + $rec.sceneCount + " 个场景") ("实际 " + $sceneDirs.Count + " 个场景目录") "Get-ChildItem 场景 -Directory" "本地电脑" }
  }
  $s5Status = "ok"
  if ($s5Diff -gt 0) { $s5Status = "diff" }
  Add-Item "家底§五↔skills" "结构" $s5Status ($rec.skillList.Count.ToString() + " 项") ($actSkills.Count.ToString() + " 个目录")
} else { Add-Skip "家底§五↔skills" "家底 §五 或 skills 取不到" }

$scenDir = Join-Path $WebDir "scenarios"
$jsonIds = @()
if (Test-Path $scenDir) { $jsonIds = @(Get-ChildItem $scenDir -Filter "*.json" | ForEach-Object { $_.BaseName } | Sort-Object) }
$idxText = Read-Text (Join-Path $scenDir "_场景身份索引.md")
$idxIds = @()
if ($idxText -ne $null) {
  foreach ($mm in [regex]::Matches($idxText, "^\|\s*[\x60]?([a-z][a-z0-9-]*)[\x60]?\s*\|", [System.Text.RegularExpressions.RegexOptions]::Multiline)) { $idxIds += $mm.Groups[1].Value }
  $idxIds = @($idxIds | Sort-Object -Unique)
}
if ($jsonIds.Count -gt 0 -and $idxIds.Count -gt 0) {
  $missIdx = @($jsonIds | Where-Object { $idxIds -notcontains $_ })
  foreach ($x in $missIdx) { Add-Diff "结构·身份索引" $x "json 有、索引没有" "缺这一行" "读 scenarios 与 _场景身份索引.md" "命令层" }
  Add-Item "场景json↔身份索引" "结构" "ok" ("json " + $jsonIds.Count) ("索引 " + $idxIds.Count)
} else { Add-Skip "场景json↔身份索引" "某一侧取不到" }

if ($rec.sceneCount -gt 0) {
  $sceneDirs3 = @(Get-ChildItem (Join-Path (Split-Path $DshHome -Parent) "Work Setting") -Directory -ErrorAction SilentlyContinue)
  $sv = "ok"
  if ($rec.sceneCount -ne $sceneDirs3.Count) { $sv = "diff" }
  Add-Item "场景目录" "结构" $sv ([string]$rec.sceneCount) ([string]$sceneDirs3.Count)
} else { Add-Skip "场景目录" "家底没写场景数" }

if ($node -ne $null) {
  $sessScript = Join-Path $WebDir "scripts\sessions.mjs"
  if (Test-Path $sessScript) {
    try {
      $out = & $node $sessScript --check 2>&1
      $txt = ($out | Out-String).Trim()
      if ($txt -match "✓|通过|OK") { Add-Item "会话检查" "会话" "ok" "—" "通过" }
      else { $short = $txt; if ($short.Length -gt 200) { $short = $short.Substring(0, 200) }; Add-Diff "会话·检查" "sessions.mjs --check" "应全部通过" $short "node sessions.mjs --check" "对应场景" }
    } catch { Add-Skip "会话检查" ("执行失败：" + $_.Exception.Message) }
  } else { Add-Skip "会话检查" ("sessions.mjs 不存在：" + $sessScript) }
} else { Add-Skip "会话检查" "没有 node" }

# ---------- 4. A 部分：调分诊 ----------
$owned = @(); $orphan = @(); $fenZhenNotes = @()
if ($WithFenZhen) {
  $fenZhen = Join-Path $ShellDir "工具\分诊.mjs"
  if ($node -ne $null -and (Test-Path $fenZhen)) {
    $env:DSH_HOME = $DshHome
    $env:DSH_SCENE_MEMORY = Join-Path $DshHome "场景"
    $raw = & $node $fenZhen --json 2>&1
    $code = $LASTEXITCODE
    $js = ($raw | Out-String)
    $parsed = $null
    try { $parsed = $js | ConvertFrom-Json } catch { $parsed = $null }
    if ($code -ne 0) { $short = $js; if ($short.Length -gt 200) { $short = $short.Substring(0, 200) }; Add-Skip "分诊" ("退出码 " + $code + "；原文前 200 字：" + $short) }
    elseif ($parsed -eq $null) { $short = $js; if ($short.Length -gt 200) { $short = $short.Substring(0, 200) }; Add-Skip "分诊" ("输出不是 JSON；前 200 字：" + $short) }
    else {
      $owned = @($parsed.owned)
      $orphan = @($parsed.orphan)
      $fenZhenNotes = @($parsed.notes)
      if ($owned.Count -eq 0 -and $orphan.Count -eq 0 -and $fenZhenNotes.Count -ge 3) {
        Add-Skip "分诊" "exit 0 但 owned/orphan 全空且 notes>=3 —— 疑似没读到场景记忆（env 不对），按失败处理"
      }
    }
  } else { Add-Skip "分诊" "没有 node 或 分诊.mjs 不存在" }
} else { Add-Skip "分诊（A 部分）" "本次未开 -WithFenZhen" }

# ---------- 5. 指纹去重 ----------
$fpPath = Join-Path (Join-Path (Split-Path $DshHome -Parent) "Work Setting\监视") "判例\指纹.jsonl"
$seen = @{}
if (Test-Path $fpPath) {
  foreach ($ln in [IO.File]::ReadAllLines($fpPath, [System.Text.Encoding]::UTF8)) {
    if ($ln.Trim() -eq "") { continue }
    try { $o = $ln | ConvertFrom-Json; $seen[[string]$o.fp] = $o } catch { }
  }
}
$newDiffs = New-Object System.Collections.ArrayList
$sameCount = 0
foreach ($d in $script:Diffs) {
  if ($seen.ContainsKey($d.fp)) { $sameCount++ } else { [void]$newDiffs.Add($d) }
}
$now = (Get-Date).ToString("yyyy-MM-dd HH:mm")
$fpAll = @{}
foreach ($k in $seen.Keys) { $fpAll[$k] = $seen[$k] }
foreach ($d in $newDiffs) {
  if ($fpAll.ContainsKey($d.fp)) { $fpAll[$d.fp].count = [int]$fpAll[$d.fp].count + 1 }
  else { $fpAll[$d.fp] = [pscustomobject]@{ fp = $d.fp; first = $now; count = 1; obj = $d.obj } }
}
$sbFp = New-Object System.Text.StringBuilder
foreach ($k in ($fpAll.Keys | Sort-Object)) { [void]$sbFp.AppendLine(($fpAll[$k] | ConvertTo-Json -Compress)) }
Write-Utf8 $fpPath $sbFp.ToString()

# ---------- 6. 调度侧 ----------
$schedLast = ""; $schedResult = ""; $schedMissed = ""
try {
  $ti = Get-ScheduledTaskInfo -TaskName "DSH-监视巡检" -ErrorAction Stop
  $schedLast = [string]$ti.LastRunTime
  $schedResult = [string]$ti.LastTaskResult
  $schedMissed = [string]$ti.NumberOfMissedRuns
} catch { $schedLast = "(取不到：任务还没建或不在本机)" }

$heartbeatAge = ""
$missedFlag = $false
if ($prevHb -ne $null -and $prevHb.finishedAt) {
  try {
    $last = [datetime]::Parse([string]$prevHb.finishedAt)
    $gap = ((Get-Date) - $last).TotalHours
    $heartbeatAge = ([math]::Round($gap, 1)).ToString() + "h"
    if ($gap -gt $StaleHours) { $missedFlag = $true }
  } catch { }
}

# ---------- 6.45 原话索引日刷（2026-11-29 · ASK A4） ----------
# 增量约 0.8 秒；失败只记一行，⛔ 不许挡后面的巡查。
$yhuaScript = Join-Path $ShellDir "工具\原话.mjs"
$yhuaLine = "原话索引 未刷（未执行）"
# 2026-11-30：日刷加日判 —— state.json 的 builtAt 落在今天 ⇒ 跳过 build（名字叫日刷，实现也要是日刷）。
$yhuaToday = $false; $yhuaAt = ""
$yhuaState = Join-Path $DshHome "storages\workbench-memory\state.json"
if (Test-Path $yhuaState) {
  try {
    $yhuaSt = Get-Content -LiteralPath $yhuaState -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($yhuaSt.builtAt) {
      $yhuaEpoch = [datetime]::SpecifyKind([datetime]'1970-01-01', [DateTimeKind]::Utc)
      $yhuaBt = $yhuaEpoch.AddMilliseconds([double]$yhuaSt.builtAt).ToLocalTime()
      $yhuaAt = $yhuaBt.ToString("HH:mm")
      if ($yhuaBt.Date -eq (Get-Date).Date) { $yhuaToday = $true }
    }
  } catch { }   # 解析失败 = 当没刷，照常 build；不许因此报错
}
if ($yhuaToday) {
  $yhuaLine = "原话索引 今日已刷（" + $yhuaAt + "），跳过"
} elseif ($node -ne $null -and (Test-Path $yhuaScript)) {
  try {
    $env:DSH_HOME = $DshHome
    # 2026-11-29 修：以前 `| Out-Null` 把退出码吞了，build 失败也写「已刷」——必须判 $LASTEXITCODE。
    $yhuaOut = & $node $yhuaScript build 2>&1
    $yhuaCode = $LASTEXITCODE
    $yhuaTxt = (($yhuaOut | Out-String))
    $yhuaFirst = (($yhuaTxt -split "`r?`n") | Where-Object { $_.Trim() -ne "" } | Select-Object -First 1)
    if ($yhuaCode -ne 0) {
      $yhuaLine = "原话索引 刷新失败（退出码 " + $yhuaCode + "：" + $yhuaFirst + "）"
    } else {
      $yM = [regex]::Match($yhuaTxt, "索引完成：\s*(\d+)\s*条")
      if ($yM.Success) {
        $yhuaLine = "原话索引 已刷 " + $yM.Groups[1].Value + " 条（" + (Get-Date).ToString("HH:mm") + "）"
      } else {
        $yhuaLine = "原话索引 刷新失败（退出码 0 但输出没有「索引完成：N 条」；首行：" + $yhuaFirst + "）"
      }
    }
  } catch { $yhuaLine = "原话索引 刷新失败（" + $_.Exception.Message + "）" }
} elseif ($node -eq $null) { $yhuaLine = "原话索引 未刷（node 解释器取不到）" } else { $yhuaLine = "原话索引 未刷（找不到 " + $yhuaScript + "）" }
# ---------- 6.46 ASK 新鲜度（重生成 _ASK.md；⛔ 失败不许静默） ----------
# 需求：ask按need-20261129 §二-1。只跑 待问.mjs 重生成，失败写一行原因，别挡后面的巡查。
$askScript = Join-Path $ShellDir "工具\待问.mjs"
$askLine = "ASK 未刷新（未执行）"
if ($node -ne $null -and (Test-Path $askScript)) {
  try {
    $env:DSH_HOME = $DshHome
    $askOut = & $node $askScript 2>&1
    $askCode = $LASTEXITCODE
    if ($askCode -ne 0) {
      $askFirst = (((($askOut | Out-String)) -split "`r?`n") | Where-Object { $_.Trim() -ne "" } | Select-Object -First 1)
      $askLine = "ASK 未刷新（退出码 " + $askCode + "：" + $askFirst + "）"
    } else {
      $askLine = "ASK 已刷新（" + (Get-Date).ToString("HH:mm") + "）"
    }
  } catch { $askLine = "ASK 未刷新（" + $_.Exception.Message + "）" }
} elseif ($node -eq $null) { $askLine = "ASK 未刷新（node 解释器取不到）" } else { $askLine = "ASK 未刷新（找不到 " + $askScript + "）" }
# ---------- 6.47 改动视图新鲜度（重生成 _改动.md；照 6.46 模子） ----------
$gdScript = Join-Path $ShellDir "工具\待改.mjs"
$gdLine = "改动 未刷新（未执行）"
if ($node -ne $null -and (Test-Path $gdScript)) {
  try {
    $gdOut = & $node $gdScript 2>&1
    $gdCode = $LASTEXITCODE
    if ($gdCode -ne 0) {
      $gdFirst = (((($gdOut | Out-String)) -split "`r?`n") | Where-Object { $_.Trim() -ne "" } | Select-Object -First 1)
      $gdLine = "改动 未刷新（退出码 " + $gdCode + "：" + $gdFirst + "）"
    } else {
      $gdLine = "改动 已刷新（" + (Get-Date).ToString("HH:mm") + "）"
    }
  } catch { $gdLine = "改动 未刷新（" + $_.Exception.Message + "）" }
} elseif ($node -eq $null) { $gdLine = "改动 未刷新（node 解释器取不到）" } else { $gdLine = "改动 未刷新（找不到 " + $gdScript + "）" }

# ---------- 6.48 未结视图新鲜度（重生成 _未结.md；照 6.46 模子） ----------
$wjScript = Join-Path $ShellDir "工具\未结.mjs"
$wjLine = "未结 未刷新（未执行）"
if ($node -ne $null -and (Test-Path $wjScript)) {
  try {
    $wjOut = & $node $wjScript 2>&1
    $wjCode = $LASTEXITCODE
    if ($wjCode -ne 0) {
      $wjFirst = (((($wjOut | Out-String)) -split "`r?`n") | Where-Object { $_.Trim() -ne "" } | Select-Object -First 1)
      $wjLine = "未结 未刷新（退出码 " + $wjCode + "：" + $wjFirst + "）"
    } else {
      $wjLine = "未结 已刷新（" + (Get-Date).ToString("HH:mm") + "）"
    }
  } catch { $wjLine = "未结 未刷新（" + $_.Exception.Message + "）" }
} elseif ($node -eq $null) { $wjLine = "未结 未刷新（node 解释器取不到）" } else { $wjLine = "未结 未刷新（找不到 " + $wjScript + "）" }
# ---------- 7. 出单 ----------
$stamp = (Get-Date).ToString("yyyy-MM-dd-HHmm")
$mdPath = Join-Path $OutDir ($stamp + ".md")
$jsPath = Join-Path $OutDir ($stamp + ".json")
$okCount = @($script:Items | Where-Object { $_.status -eq "ok" }).Count
$skipCount = $script:Skips.Count

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("# 巡查单 · " + (Get-Date).ToString("yyyy-MM-dd HH:mm"))
[void]$sb.AppendLine("")
[void]$sb.AppendLine("- 主机：" + $actHost + "｜家底目录：" + $JiaDiDir)
[void]$sb.AppendLine("- 覆盖：14 项 / " + $script:Items.Count + " 条明细 → 一致 " + $okCount + " · 差异 " + $script:Diffs.Count + " 条（分布在 " + @($script:Items | Where-Object { $_.status -eq "diff" }).Count + " 项里）· 其中本次新增 " + $newDiffs.Count + " · 复现 " + $sameCount + " · 未覆盖 " + $skipCount)
if ($missedFlag) {
  [void]$sb.AppendLine("")
  [void]$sb.AppendLine("⚠ 漏跑：上次成功 " + [string]$prevHb.finishedAt + "（距今 " + $heartbeatAge + " > 阈值 " + $StaleHours + "h），本轮补跑")
}
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 覆盖")
[void]$sb.AppendLine("")
foreach ($it in $script:Items) {
  $mark = "✅"
  if ($it.status -eq "diff") { $mark = "❌" }
  [void]$sb.AppendLine("- " + $mark + " [" + $it.cat + "] " + $it.id + "：记录 " + $it.record + " ／ 实况 " + $it.actual)
}
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 调度侧")
[void]$sb.AppendLine("")
if ($heartbeatAge -eq "") { [void]$sb.AppendLine("- 心跳：首次运行 / 无历史") } else { [void]$sb.AppendLine("- 心跳：上次成功距今 " + $heartbeatAge) }
[void]$sb.AppendLine("- 计划任务：上次 " + $schedLast + "｜LastTaskResult " + $schedResult + "｜MissedRuns " + $schedMissed)



[void]$sb.AppendLine("- " + $yhuaLine)
[void]$sb.AppendLine("- " + $askLine)
[void]$sb.AppendLine("- " + $gdLine)
[void]$sb.AppendLine("- " + $wjLine)

[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 差异（B 巡检）")
[void]$sb.AppendLine("")
if ($script:Diffs.Count -eq 0) { [void]$sb.AppendLine("（0 条）") }
else {
  [void]$sb.AppendLine("| # | 类别 | 对象 | 记录说什么 | 实况是什么 | 证据 | 该谁补 | 本次 |")
  [void]$sb.AppendLine("|---|---|---|---|---|---|---|---|")
  $i = 0
  foreach ($d in $script:Diffs) {
    $i++
    $tag = "新增"
    if ($seen.ContainsKey([string]$d.fp)) { $tag = "复现" }
    [void]$sb.AppendLine("| " + $i + " | " + $d.cat + " | " + $d.obj + " | " + $d.record + " | " + $d.actual + " | " + $d.ev + " | " + $d.who + " | " + $tag + " |")
  }
}
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 有主（A 分诊 · 原样转述）")
[void]$sb.AppendLine("")
if ($owned.Count -eq 0) { [void]$sb.AppendLine("（0 条）") }
else { foreach ($o in $owned) { [void]$sb.AppendLine("- [" + $o.owner + "] " + $o.what + "（" + $o.src + "）") } }
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 无主（A 分诊 · 原样转述）")
[void]$sb.AppendLine("")
if ($orphan.Count -eq 0) { [void]$sb.AppendLine("（0 条）") }
else { foreach ($o in $orphan) { [void]$sb.AppendLine("- " + $o.what + "（" + $o.src + "）") } }
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 分诊附注")
[void]$sb.AppendLine("")
if ($fenZhenNotes.Count -eq 0) { [void]$sb.AppendLine("（无）") }
else { foreach ($n in $fenZhenNotes) { [void]$sb.AppendLine("- " + $n) } }
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 已核对无差异（摘要）")
[void]$sb.AppendLine("")
foreach ($it in ($script:Items | Where-Object { $_.status -eq "ok" })) { [void]$sb.AppendLine("- " + $it.id) }
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 本轮未覆盖")
[void]$sb.AppendLine("")
if ($script:Skips.Count -eq 0) { [void]$sb.AppendLine("（无）") }
else { foreach ($s in $script:Skips) { [void]$sb.AppendLine("- " + $s.what + "：" + $s.why) } }
[void]$sb.AppendLine("")
[void]$sb.AppendLine("## 复现（旧差异，仍未消除）")
[void]$sb.AppendLine("")
if ($sameCount -eq 0) { [void]$sb.AppendLine("（无）") }
else { [void]$sb.AppendLine("- " + $sameCount + " 条旧差异这次仍然存在，已在上表标「复现」，不另列") }
Write-Utf8 $mdPath $sb.ToString()

$resObj = [pscustomobject]@{
  at = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  ok = $true
  diffCount = $script:Diffs.Count
  newCount = $newDiffs.Count
  sameCount = $sameCount
  skipCount = $skipCount
  missed = $missedFlag
  md = $mdPath
  writes = @($script:Writes)
}
Write-Utf8 $jsPath ($resObj | ConvertTo-Json -Depth 5)

# ---------- 7.5 上报：有新增差异就派单给命令台（2026-11-25 lead 接上） ----------
# 只在「有新增差异 / 漏跑」时报：同一批差异天天刷屏没用，要的是「有人被通知到」。
$report = [pscustomobject]@{ attempted = $false; ok = $true; id = ""; note = "本次无新增差异，不上报" }
if ($ForceReport -or ($newDiffs.Count -gt 0) -or $missedFlag) {
  try {
    $root = Split-Path $DshHome -Parent
    $shellDir = Join-Path $root "Ontology\壳"
    $paiScript = Join-Path $shellDir "工具\派单.mjs"
    if (-not (Test-Path $paiScript)) { throw ("找不到派单工具：" + $paiScript) }
    $names = (@($newDiffs | ForEach-Object { $_.obj }) | Where-Object { $_ }) -join "、"
    if (-not $names) { $names = "见单子" }
    $mdRel = "Work Setting\监视\巡查\" + (Split-Path $mdPath -Leaf)
    $body = "巡查：" + $script:Diffs.Count + " 条与家底不符（新增 " + $newDiffs.Count + "）：" + $names + "。单子 " + $mdRel + "，请定谁补，下轮自动核。"
    if ($body.Length -gt 195) { $body = $body.Substring(0, 192) + "..." }
    $env:DSH_HOME = $DshHome
    Push-Location $shellDir
    try { $out = (& node $paiScript --to command $body --go 2>&1 | Out-String) } finally { Pop-Location }
    $m = [regex]::Match($out, "派单 id：([0-9a-f]{8})")
    if ($m.Success) {
      $report = [pscustomobject]@{ attempted = $true; ok = $true; id = $m.Groups[1].Value; note = "已上报命令台" }
    } else {
      $report = [pscustomobject]@{ attempted = $true; ok = $false; id = ""; note = ("派单未拿到 id，输出：" + (($out.Trim()) -replace "\s+", " ")) }
    }
  } catch {
    $report = [pscustomobject]@{ attempted = $true; ok = $false; id = ""; note = ("上报失败：" + $_.Exception.Message) }
  }
}
if ($report.attempted) { Write-Output ("[上报] ok=" + $report.ok + " id=" + $report.id + " " + $report.note) }
else { Write-Output ("[上报] 跳过：" + $report.note) }

# ---------- 8. 心跳收尾 + 状态灯 ----------
$fin = (Get-Date).ToString("yyyy-MM-ddTHH:mm:sszzz")
$hb = [pscustomobject]@{
  startedAt = $started
  finishedAt = $fin
  ok = $true
  result = "ok"
  diffCount = $script:Diffs.Count
  newCount = $newDiffs.Count
  missed = $missedFlag
  href = $mdPath
  report = $report
  scheduler = [pscustomobject]@{ lastRunTime = $schedLast; lastTaskResult = $schedResult; numberOfMissedRuns = $schedMissed }
}
Write-Utf8 $hbPath ($hb | ConvertTo-Json -Depth 5)

$statusPath = Join-Path $OutDir "最新状态.json"
Write-Utf8 $statusPath (([pscustomobject]@{ at = $fin; ok = $true; diffCount = $script:Diffs.Count; newCount = $newDiffs.Count; missed = $missedFlag; href = $mdPath; report = $report }) | ConvertTo-Json)

Write-Output ("OK " + $mdPath + " diffs=" + $script:Diffs.Count + " new=" + $newDiffs.Count + " skipped=" + $skipCount + " same=" + $sameCount)
