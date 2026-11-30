$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false, $true)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false, $true)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class KiteNativeUIA {
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr handle, uint ms);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessTimes(IntPtr h, out long creation, out long exit, out long kernel, out long user);
 [DllImport("kernel32.dll", EntryPoint="QueryFullProcessImageNameW", ExactSpelling=true, CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder path, ref uint size);
 public delegate bool EnumProc(IntPtr h, IntPtr p);
 [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr p);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [StructLayout(LayoutKind.Sequential)] public struct KEY { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
 [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public KEY key; [FieldOffset(0)] public long mouse0; [FieldOffset(8)] public long mouse1; [FieldOffset(16)] public long mouse2; [FieldOffset(24)] public long mouse3; }
 [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
 [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
 public static void OpenApplicationMenu() {
  var keys = new INPUT[4];
  keys[0].type=1; keys[0].data.key.vk=0x79; // F10 focuses the application menu button.
  keys[1]=keys[0]; keys[1].data.key.flags=2;
  keys[2].type=1; keys[2].data.key.vk=0x28; keys[2].data.key.flags=1; // ArrowDown opens it.
  keys[3]=keys[2]; keys[3].data.key.flags=3;
  if(SendInput(4,keys,Marshal.SizeOf(typeof(INPUT)))!=4) throw new Exception("uia_send_input_failed");
 }
 public static void PressModelPickerKey(ushort key) {
  var a = new INPUT[2]; a[0].type=1; a[0].data.key.vk=key;
  a[1]=a[0]; a[1].data.key.flags=2;
  if(SendInput(2,a,Marshal.SizeOf(typeof(INPUT)))!=2) throw new Exception("uia_send_input_failed");
 }
 public static void UnicodeText(string text) {
  foreach(char c in text) {
   var a = new INPUT[2]; a[0].type=1; a[0].data.key.scan=c; a[0].data.key.flags=4;
   a[1]=a[0]; a[1].data.key.flags=6;
   if(SendInput(2,a,Marshal.SizeOf(typeof(INPUT)))!=2) throw new Exception("uia_send_input_failed");
  }
 }
 public static IntPtr Window(uint pid) {
  IntPtr found=IntPtr.Zero; int count=0;
  EnumWindows((h,p)=> {uint actual; GetWindowThreadProcessId(h,out actual); if(actual==pid && IsWindowVisible(h)){found=h;count++;} return true;},IntPtr.Zero);
  if(count>1) throw new Exception("uia_original_window_not_unique"); return found;
 }
}
'@
function Fail([string]$code) { throw $code }
function Verify-Original($h, $r) {
 if ([KiteNativeUIA]::WaitForSingleObject($h, 0) -ne 258) { Fail 'uia_original_process_not_alive' }
 [long]$born=0; [long]$exit=0; [long]$kernel=0; [long]$user=0
 if (-not [KiteNativeUIA]::GetProcessTimes($h,[ref]$born,[ref]$exit,[ref]$kernel,[ref]$user) -or $born.ToString() -cne $r.creationTime) { Fail 'uia_original_birth_changed' }
 $path=New-Object System.Text.StringBuilder 32768; [uint32]$length=32768
 if (-not [KiteNativeUIA]::QueryFullProcessImageName($h,0,$path,[ref]$length) -or -not [string]::Equals($path.ToString(),$r.executablePath,[StringComparison]::OrdinalIgnoreCase)) { Fail 'uia_original_image_changed' }
}
function Describe($e, [bool]$cached=$false) {
 $c=if($cached){$e.Cached}else{$e.Current}
 $runtime=if($cached){$e.GetCachedPropertyValue([System.Windows.Automation.AutomationElement]::RuntimeIdProperty)}else{$e.GetRuntimeId()}
 $row=@{runtimeId=@($runtime);name=$c.Name;controlType=$c.ControlType.ProgrammaticName;automationId=$c.AutomationId;enabled=$c.IsEnabled;offscreen=$c.IsOffscreen}
 $pattern=$null
 # Text ranges always read the actual complete text; only this one snapshot's
 # scalar properties/pattern availability are prefetched in one UIA request.
 if (-not $cached -or $e.GetCachedPropertyValue([System.Windows.Automation.AutomationElement]::IsTextPatternAvailableProperty)) {
  if ($e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) { $row.text=$pattern.DocumentRange.GetText(-1) }
 }
 $pattern=$null
 if($cached) {
  if($e.GetCachedPropertyValue([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)) { $pattern=$e.GetCachedPattern([System.Windows.Automation.ValuePattern]::Pattern); $row.value=$pattern.Cached.Value }
 } elseif ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) { $row.value=$pattern.Current.Value }
 foreach($field in @('name','text','value')) { if ($row.ContainsKey($field) -and $row[$field].Length -gt 2097152) { Fail 'uia_full_property_too_large' } }
 return $row
}
function Find-Named($root,$r,$allowMissing=$false) {
 $found=@(); $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
 if ($all.Count -gt 512) { Fail 'uia_tree_too_large' }
 $regex=$null
 if ($r.match -eq 'regex') { $regex=[System.Text.RegularExpressions.Regex]::new($r.name,[System.Text.RegularExpressions.RegexOptions]::CultureInvariant,[TimeSpan]::FromMilliseconds(100)) }
 foreach($e in $all) {
  if (-not (($null -eq $regex -and $e.Current.Name -ceq $r.name) -or ($null -ne $regex -and $regex.IsMatch($e.Current.Name)))) { continue }
  if (-not $e.Current.IsEnabled -or $e.Current.IsOffscreen) { continue }
  $pattern=$null; $eligible=$false
  if ($r.action -eq 'clickByName') {
   $eligible=$e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)
  } elseif ($r.action -eq 'fillByName') {
   if ($e.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or -not $e.Current.IsKeyboardFocusable) { continue }
   $eligible=$e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)
   if (-not $eligible) { $pattern=$null; $eligible=$e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern) }
  }
  if ($eligible) { $found+=,$e }
 }
 if ($found.Count -eq 0 -and $allowMissing) { return $null }
 if ($found.Count -ne 1) { Fail 'uia_named_element_not_unique' }
 return $found[0]
}
function Invoke-Element($e) {
 if (-not $e.Current.IsEnabled -or $e.Current.IsOffscreen) { Fail 'uia_element_not_actionable' }
 $pattern=$null
 if (-not $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { Fail 'uia_invoke_pattern_missing' }
 $pattern.Invoke()
}
# The installed Stop fixture uses the ordinary composer model picker; this
# helper never falls back to the first name match or generic input injection.
function Find-FixedModelControl($root,$r,[string]$name,$role) {
 $nameCondition=New-Object System.Windows.Automation.PropertyCondition -ArgumentList @([System.Windows.Automation.AutomationElement]::NameProperty,$name)
 $roleCondition=New-Object System.Windows.Automation.PropertyCondition -ArgumentList @([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$role)
 $condition=New-Object System.Windows.Automation.AndCondition -ArgumentList @($nameCondition,$roleCondition)
 $controls=@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition) | Where-Object {
  $_.Current.ProcessId -eq $r.pid -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen -and $_.Current.Name -ceq $name
 })
 if ($controls.Count -ne 1) { Fail ('uia_fixed_model_control_not_unique:' + $controls.Count) }
 return $controls[0]
}
function Find-FixedModelPopup($root,$r) {
 return (Find-FixedModelControl $root $r '模型与思考程度' ([System.Windows.Automation.ControlType]::Window))
}
function Find-NativeMenuItem($h, $r, $actionClock, [string]$name, [bool]$canExpand) {
 # Popups can be desktop children. Find them again at each level in the retained Main.
 do {
  Verify-Original $h $r
  $menus=[System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$r.pid))
  $choices=@(); foreach($menu in $menus) {
   $items=$menu.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::MenuItem))
   foreach($item in $items) {
    if ($item.Current.Name -notmatch $name -or -not $item.Current.IsEnabled -or $item.Current.IsOffscreen) { continue }
    $pattern=$null
    $expandable=$canExpand -and $item.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$pattern)
    if (-not $expandable -and -not $item.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { continue }
    $duplicate=$false
    foreach($choice in $choices) { if ([System.Windows.Automation.Automation]::Compare($choice,$item)) { $duplicate=$true; break } }
    if (-not $duplicate) { $choices+=,$item }
   }
  }
  if ($choices.Count -gt 1) { Fail 'uia_quit_menu_not_unique' }
  if ($choices.Count -eq 1) { return $choices[0] }
  Start-Sleep -Milliseconds 10
 } while ($actionClock.ElapsedMilliseconds -lt $r.budgetMs)
 Fail 'uia_quit_menu_not_unique'
}
[Console]::WriteLine('{"ready":true}')
while ($null -ne ($line=[Console]::ReadLine())) {
 $id=$null; $h=[IntPtr]::Zero; $failure=$null; $result=$null
 try {
  if ($line.Length -gt 1048576) { Fail 'uia_request_too_large' }
  $r=$line | ConvertFrom-Json; $id=$r.id
  $keys=@($r.PSObject.Properties.Name)
  foreach($key in $keys) { if ($key -notin @('id','pid','creationTime','executablePath','action','name','match','text','inputMethod','budgetMs')) { Fail 'uia_request_unknown_field' } }
  if (($r.budgetMs -isnot [int] -and $r.budgetMs -isnot [long]) -or $r.budgetMs -lt 1 -or $r.budgetMs -gt 10000) { Fail 'uia_action_budget_invalid' }
  $actionClock=[System.Diagnostics.Stopwatch]::StartNew()
  if ($id -isnot [string] -or $id -notmatch '^[a-f0-9]{32}$' -or $r.pid -lt 1 -or $r.pid -gt 4294967295 -or $r.creationTime -isnot [string] -or $r.creationTime -notmatch '^[0-9]{1,20}$' -or $r.executablePath -isnot [string] -or $r.executablePath.Length -gt 32768 -or -not [IO.Path]::IsPathRooted($r.executablePath)) { Fail 'uia_identity_invalid' }
  if ($r.action -notin @('snapshot','clickByName','fillByName','quit','openFixedModelPicker','selectFixedModel','closeFixedModelPicker','openWorkspacePermissionMenu','selectWorkspacePermission')) { Fail 'uia_action_invalid' }
  if ($r.action -in @('clickByName','fillByName')) { if ($r.name -isnot [string] -or $r.name.Length -lt 1 -or $r.name.Length -gt 256 -or $r.match -notin @('exact','regex')) { Fail 'uia_selector_invalid' } }
  if ($r.action -eq 'fillByName' -and ($r.text -isnot [string] -or $r.text.Length -gt 65536)) { Fail 'uia_text_invalid' }
  if ('inputMethod' -in $keys -and ($r.action -ne 'fillByName' -or $r.inputMethod -cne 'keyboard' -or $r.match -cne 'exact')) { Fail 'uia_input_method_invalid' }
  $h=[KiteNativeUIA]::OpenProcess(0x101000,$false,[uint32]$r.pid)
  if ($h -eq [IntPtr]::Zero) { Fail 'uia_original_process_unavailable' }
  Verify-Original $h $r
  $window=[KiteNativeUIA]::Window([uint32]$r.pid)
  # A snapshot is an observation. The retained original process can still be
  # opening its window; do not poison the driver before the caller's deadline.
  if ($window -eq [IntPtr]::Zero) {
   if ($r.action -ne 'snapshot') { Fail 'uia_original_window_missing' }
   $result=@{elements=@()}
  } else {
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($window)
  if ($root.Current.ProcessId -ne $r.pid) { Fail 'uia_window_identity_changed' }
  if ($r.action -eq 'snapshot') {
   try {
   # A new request for every snapshot, never reused across reads or actions.
   $cache=New-Object System.Windows.Automation.CacheRequest
   $cache.TreeScope=[System.Windows.Automation.TreeScope]::Element
   $cache.TreeFilter=[System.Windows.Automation.Automation]::RawViewCondition
   foreach($property in @(
    [System.Windows.Automation.AutomationElement]::NameProperty,
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
    [System.Windows.Automation.AutomationElement]::IsEnabledProperty,
    [System.Windows.Automation.AutomationElement]::IsOffscreenProperty,
    [System.Windows.Automation.AutomationElement]::IsTextPatternAvailableProperty,
    [System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty,
    [System.Windows.Automation.ValuePattern]::ValueProperty
   )) { $cache.Add($property) }
   $cache.Add([System.Windows.Automation.ValuePattern]::Pattern)
   $active=$cache.Activate()
   try { $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) }
   finally { $active.Dispose() }
   if ($all.Count -gt 512) { Fail 'uia_tree_too_large' }
   $rows=@(); foreach($e in $all) { Verify-Original $h $r; $rows+=,(Describe $e $true) }
   # Chromium creates its Document provider asynchronously. An empty snapshot
   # never satisfies the caller's required full-text/Document assertions.
   if (@($rows | Where-Object { $_.controlType -eq 'ControlType.Document' }).Count -eq 0) { $result=@{elements=@()} }
   else { $result=@{elements=$rows} }
   } catch {
    $cause=$_.Exception
    while($null -ne $cause.InnerException){$cause=$cause.InnerException}
    # A renderer can replace its provider between FindAll/TryGetPattern/GetText.
    # Discard the entire observation. Identity/protocol/size/other errors fail.
    $providerChanged=$cause -is [System.Windows.Automation.ElementNotAvailableException] -or
     $cause.HResult -eq -2147220991 -or $cause.HResult -eq -2147220988 -or
     (($cause -is [InvalidOperationException] -or $cause -is [System.Runtime.InteropServices.COMException]) -and $cause.Message -ceq 'Pattern not found')
    if(-not $providerChanged){throw}
    $result=@{elements=@();observation=@{code='uia_snapshot_changed';type=$cause.GetType().FullName;hresult=$cause.HResult}}
   }
  } elseif ($r.action -in @('selectFixedModel','closeFixedModelPicker')) {
   $popup=Find-FixedModelPopup $root $r
   if ($r.action -eq 'closeFixedModelPicker') {
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_popup_not_foreground' }
    $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $focused -or $focused.Current.ProcessId -ne $r.pid) { Fail 'uia_model_popup_focus_not_owned' }
    $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
    $inScope=$false; $depth=0
    for ($parent=$focused; $null -ne $parent -and $depth -lt 128; $parent=$walker.GetParent($parent)) {
     $depth++
     if ([System.Windows.Automation.Automation]::Compare($parent,$popup)) { $inScope=$true; break }
    }
    if (-not $inScope) { Fail 'uia_model_popup_focus_outside' }
    Verify-Original $h $r
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_popup_not_foreground' }
    [KiteNativeUIA]::PressModelPickerKey(0x1b)
    Verify-Original $h $r
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_popup_foreground_after' }
    $result=@{modelPickerDismissed=$true}
   } else {
    $option=Find-FixedModelControl $popup $r '选择模型 fixed' ([System.Windows.Automation.ControlType]::ListItem)
    Verify-Original $h $r
    Invoke-Element $option
    $result=@{optionInvoked=$true}
   }
  } elseif ($r.action -eq 'selectWorkspacePermission') {
   $menu=Find-FixedModelControl $root $r '权限：自动审核' ([System.Windows.Automation.ControlType]::Menu)
   $choice=Find-FixedModelControl $menu $r '工作区内修改 允许工作区写入；外部写入和联网须批准' ([System.Windows.Automation.ControlType]::RadioButton)
   Verify-Original $h $r
   Invoke-Element $choice
   $result=@{workspacePermissionSelected=$true}
  } elseif ($r.action -in @('openFixedModelPicker','openWorkspacePermissionMenu')) {
   if ($r.action -eq 'openWorkspacePermissionMenu') {
    if ($r.name -cne '权限：自动审核' -or $r.match -cne 'exact') { Fail 'uia_workspace_permission_name_invalid' }
   } elseif ($r.name -cnotin @('模型：选择模型','选择模型，当前 未选择') -or $r.match -cne 'exact') { Fail 'uia_fixed_model_name_invalid' }
   $searchRoot=$root
   if ($r.name -ceq '选择模型，当前 未选择') { $searchRoot=Find-FixedModelPopup $root $r }
   $e=Find-FixedModelControl $searchRoot $r $r.name ([System.Windows.Automation.ControlType]::Button)
   Verify-Original $h $r
   $expand=$null
   if ($e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$expand)) {
    if ($expand.Current.ExpandCollapseState -ne [System.Windows.Automation.ExpandCollapseState]::Collapsed) { Fail 'uia_expected_model_picker_collapsed' }
    Verify-Original $h $r
    $expand.Expand()
    if ($r.action -eq 'openWorkspacePermissionMenu') { $result=@{workspacePermissionMenuActivated=$true} }
    else { $result=@{modelPickerActivated=$true} }
   } else {
    if (-not $e.Current.IsKeyboardFocusable) { Fail 'uia_model_button_not_keyboard_focusable' }
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window -and -not [KiteNativeUIA]::SetForegroundWindow($window)) { Fail 'uia_foreground_failed' }
    $e.SetFocus()
    do {
     Verify-Original $h $r
     if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_foreground_before' }
     $focus=[System.Windows.Automation.AutomationElement]::FocusedElement
     if ($null -ne $focus -and $focus.Current.ProcessId -eq $r.pid -and $focus.Current.Name -ceq $r.name -and $focus.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and [System.Windows.Automation.Automation]::Compare($e,$focus)) { break }
     Start-Sleep -Milliseconds 20
    } while ($actionClock.ElapsedMilliseconds -lt $r.budgetMs)
    if ($actionClock.ElapsedMilliseconds -ge $r.budgetMs) { Fail 'uia_model_button_focus_timeout' }
    Verify-Original $h $r
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_foreground_before' }
    [KiteNativeUIA]::PressModelPickerKey(0x20)
    Verify-Original $h $r
    if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_model_foreground_after' }
    if ($r.action -eq 'openWorkspacePermissionMenu') { $result=@{workspacePermissionMenuActivated=$true} }
    else { $result=@{modelPickerActivated=$true} }
   }
  } elseif ($r.action -eq 'quit') {
   if ([KiteNativeUIA]::GetForegroundWindow() -ne $window -and -not [KiteNativeUIA]::SetForegroundWindow($window)) { Fail 'uia_foreground_failed' }
   Verify-Original $h $r
   if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_focus_changed' }
   [KiteNativeUIA]::OpenApplicationMenu()
   $file=Find-NativeMenuItem $h $r $actionClock '^(File|文件)(\(&F\))?$' $true
   Verify-Original $h $r
   $expand=$null
   if ($file.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$expand)) { $expand.Expand() } else { Invoke-Element $file }
   $quit=Find-NativeMenuItem $h $r $actionClock '^(Quit|Exit|退出)(\([&A-Z]\))?(\s+.*)?$' $false
   Verify-Original $h $r; Invoke-Element $quit; $result=@{quitRequested=$true}
  } else {
   $e=Find-Named $root $r; Verify-Original $h $r
   if ($r.action -eq 'clickByName') { $before=Describe $e; Invoke-Element $e; $result=@{invoked=$before} }
   else {
    if (-not $e.Current.IsEnabled -or -not $e.Current.IsKeyboardFocusable -or $e.Current.IsOffscreen) { Fail 'uia_input_not_actionable' }
    $pattern=$null
    if ($r.inputMethod -ne 'keyboard' -and $e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and -not $pattern.Current.IsReadOnly) { $pattern.SetValue($r.text) }
    else {
     if (-not [KiteNativeUIA]::SetForegroundWindow($window)) { Fail 'uia_foreground_failed' }
     $e.SetFocus(); Verify-Original $h $r
     if ($r.inputMethod -eq 'keyboard') {
      # Chromium's exact focus fact arrives asynchronously after SetFocus.
      # Only readiness is retried: input is issued once, after the exact Edit is active.
      $focusReady=$false
      $focusRole='unavailable'
      $focusOwn=$false
      $focusNameMatches=$false
      do {
       Verify-Original $h $r
       if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_keyboard_foreground_before' }
       $candidate=Find-Named $root $r $true
       $focused=[System.Windows.Automation.AutomationElement]::FocusedElement
       if ($null -ne $focused) {
        $focusOwn=$focused.Current.ProcessId -eq $r.pid
        if ($focusOwn) {
         $focusRole=$focused.Current.ControlType.ProgrammaticName
         $focusNameMatches=$focused.Current.Name -ceq $r.name
        }
        if ($null -ne $candidate -and $focusOwn -and [System.Windows.Automation.Automation]::Compare($candidate,$focused)) {
         $e=$candidate
         $focusReady=$true
         break
        }
       }
       Start-Sleep -Milliseconds 20
      } while ($actionClock.ElapsedMilliseconds -lt $r.budgetMs)
      if (-not $focusReady) { Fail ("uia_keyboard_element_focus_before:own=$focusOwn,role=$focusRole,nameMatches=$focusNameMatches") }
     } elseif (-not [System.Windows.Automation.Automation]::Compare($e,[System.Windows.Automation.AutomationElement]::FocusedElement)) { Fail 'uia_focus_changed' }
     $old=Describe $e
     if ($r.inputMethod -eq 'keyboard') {
      # A blank Chromium Edit can echo its exact accessible Name through
      # TextPattern; require the independently empty ValuePattern.
      $emptyTextOrName=(-not $old.ContainsKey('text')) -or $old.text -ceq '' -or $old.text -ceq $r.name
      if (-not $old.ContainsKey('value') -or $old.value -cne '' -or -not $emptyTextOrName) { Fail 'uia_keyboard_input_not_empty' }
     } elseif (($old.ContainsKey('text') -and $old.text -ne '') -or ($old.ContainsKey('value') -and $old.value -ne '')) { Fail 'uia_keyboard_input_not_empty' }
     if ($r.inputMethod -eq 'keyboard' -and [KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_keyboard_foreground_before' }
     [KiteNativeUIA]::UnicodeText($r.text)
     if ($r.inputMethod -eq 'keyboard') {
      Verify-Original $h $r
      if ([KiteNativeUIA]::GetForegroundWindow() -ne $window) { Fail 'uia_keyboard_foreground_after' }
      if (-not [System.Windows.Automation.Automation]::Compare($e,[System.Windows.Automation.AutomationElement]::FocusedElement)) { Fail 'uia_keyboard_element_focus_after' }
     }
    }
    # Chromium applies UIA SetValue/keyboard input asynchronously. Observe the
    # single original write within its existing action budget; never send twice.
    do {
     Verify-Original $h $r; $actual=Describe $e
     $exactValue=$actual.ContainsKey('value') -and $actual.value -ceq $r.text
     $exactLegacyText=$r.inputMethod -ne 'keyboard' -and $actual.ContainsKey('text') -and $actual.text -ceq $r.text
     if ($exactValue -or $exactLegacyText) { $result=@{filled=$r.text;element=$actual}; break }
     Start-Sleep -Milliseconds 10
    } while ($actionClock.ElapsedMilliseconds -lt $r.budgetMs)
    if ($null -eq $result) { Fail 'uia_full_input_mismatch' }
   }
  }
  }
 } catch { $failure=$_.Exception.Message }
 finally { if ($h -ne [IntPtr]::Zero -and -not [KiteNativeUIA]::CloseHandle($h)) { if ($null -ne $failure) { $failure += '; uia_original_handle_close_unknown' } else { $failure='uia_original_handle_close_unknown' } } }
 if ($null -ne $failure) { $response=@{id=$id;error=$failure} } else { $response=@{id=$id;result=$result} }
 $json=$response | ConvertTo-Json -Compress -Depth 12
 if ($json.Length -gt 8388608) { $json=@{id=$id;error='uia_full_snapshot_too_large'} | ConvertTo-Json -Compress }
 [Console]::WriteLine($json)
}
