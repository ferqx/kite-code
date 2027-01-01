#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <uiautomation.h>
#include <wrl/client.h>
#include <fcntl.h>
#include <io.h>
#include <cstdio>
#include <string>
#include <vector>
#include <algorithm>
#include "../../service/native/windows-computer-owner.h"
#include "../../service/native/windows-computer-actions.h"
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "uiautomationcore.lib")

using Microsoft::WRL::ComPtr;
using std::wstring;

static bool desktopAvailable() {
  HDESK desktop = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  if (!desktop) return false;
  wchar_t name[128]{};
  DWORD bytes = 0;
  bool valid = GetUserObjectInformationW(desktop, UOI_NAME, name, sizeof(name), &bytes)
               && !_wcsicmp(name, L"Default");
  CloseDesktop(desktop);
  return valid;
}

// Store apps can render inside an ApplicationFrameHost owned top-level HWND.
// Require the system host and one visible CoreWindow of the exact approved process.
static bool hostedWindow(HWND frame, DWORD pid, const wstring& instance) {
  wchar_t cls[128]{}, system[MAX_PATH]{}, path[MAX_PATH]{};
  DWORD host=0, size=MAX_PATH;
  if (!GetClassNameW(frame,cls,128) || wcscmp(cls,L"ApplicationFrameWindow") ||
      GetAncestor(frame,GA_ROOT)!=frame || !IsWindowVisible(frame) || IsIconic(frame) ||
      !IsWindowEnabled(frame) || !GetWindowThreadProcessId(frame,&host) ||
      !GetSystemDirectoryW(system,MAX_PATH)) return false;
  Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,host)};
  if (!process.value || !QueryFullProcessImageNameW(process.value,0,path,&size) ||
      _wcsicmp(path,(wstring(system)+L"\\ApplicationFrameHost.exe").c_str())) return false;
  HWND core=FindWindowExW(frame,nullptr,L"Windows.UI.Core.CoreWindow",nullptr);
  DWORD actual=0;
  return core && !FindWindowExW(frame,core,L"Windows.UI.Core.CoreWindow",nullptr) &&
      IsWindowVisible(core) && GetWindowThreadProcessId(core,&actual) && actual==pid &&
      processInstance(pid,instance);
}

struct Target {
  HWND window;
  DWORD pid;
  wstring instance, app;
  RECT rect{};
  POINT origin{};
  HWND foreground = GetForegroundWindow();

  bool valid() const {
    RECT current{};
    POINT position{};
    DWORD affinity = 0;
    if (!foreground || GetForegroundWindow() != foreground || !desktopAvailable() ||
        (!owner(window, pid, instance) && !hostedWindow(window,pid,instance)) || !GetClientRect(window, &current) ||
        !EqualRect(&rect, &current) || !ClientToScreen(window, &position) ||
        position.x != origin.x || position.y != origin.y ||
        !GetWindowDisplayAffinity(window,&affinity) || affinity != WDA_NONE) return false;
    Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
    wchar_t image[32768]{};
    DWORD length = 32768;
    if (!process.value || !QueryFullProcessImageNameW(process.value, 0, image, &length)) return false;
    auto base = wcsrchr(image, L'\\');
    if (!base) return false;
    return !_wcsicmp(base+1, app.c_str()) || !_wcsicmp(base+1, (app+L".exe").c_str());
  }

  bool safe() const {
    if (!valid()) return false;
    ComPtr<IUIAutomation2> api;
    ComPtr<IUIAutomationElement> root, password;
    ComPtr<IUIAutomationCondition> condition;
    VARIANT yes{};
    yes.vt=VT_BOOL;
    yes.boolVal=VARIANT_TRUE;
    return SUCCEEDED(CoCreateInstance(CLSID_CUIAutomation8,nullptr,CLSCTX_INPROC_SERVER,
                                      IID_PPV_ARGS(&api))) && api &&
           SUCCEEDED(api->put_AutoSetFocus(FALSE)) &&
           SUCCEEDED(api->ElementFromHandle(window,&root)) && root &&
           SUCCEEDED(api->CreatePropertyCondition(UIA_IsPasswordPropertyId,yes,&condition)) &&
           condition && SUCCEEDED(root->FindFirst(TreeScope_Subtree,condition.Get(),&password)) &&
           !password && valid();
  }

  bool inside(POINT p) const {
    // Exclude custom title bars and resize borders even for frameless apps.
    return p.x>=4 && p.y>=48 && p.x<rect.right-4 && p.y<rect.bottom-4;
  }
};

static bool capture(const Target& target, std::vector<BYTE>& pixels, std::string& digest) {
  const LONG width=target.rect.right, height=target.rect.bottom;
  if (width<=0 || height<=0 || width>4096 || height>4096 || width*height>9000000 ||
      !target.safe()) return false;
  BITMAPINFO info{};
  info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
  info.bmiHeader.biWidth=width;
  info.bmiHeader.biHeight=-height;
  info.bmiHeader.biPlanes=1;
  info.bmiHeader.biBitCount=32;
  info.bmiHeader.biCompression=BI_RGB;
  HDC dc=CreateCompatibleDC(nullptr);
  if (!dc) return false;
  void* data=nullptr;
  HBITMAP dib=CreateDIBSection(dc,&info,DIB_RGB_COLORS,&data,nullptr,0);
  HGDIOBJ prior=dib ? SelectObject(dc,dib) : nullptr;
  if (prior && data) {
    const size_t length=static_cast<size_t>(width)*height*4;
    memset(data,0,length);
    if (PrintWindow(target.window,dc,PW_CLIENTONLY | PW_RENDERFULLCONTENT) && GdiFlush()) {
      auto bytes=static_cast<BYTE*>(data);
      pixels.assign(bytes,bytes+length);
    }
    SelectObject(dc,prior);
  }
  if (dib) DeleteObject(dib);
  DeleteDC(dc);
  if (pixels.empty() || !target.safe()) return false;
  bool varied=false;
  for (size_t i=0;i<pixels.size();i+=4) {
    if (memcmp(pixels.data()+i,pixels.data(),3)) varied=true;
    pixels[i+3]=255;
  }
  if (!varied) return false;
  BCRYPT_ALG_HANDLE algorithm=nullptr;
  BCRYPT_HASH_HANDLE hash=nullptr;
  BYTE output[32]{};
  LONG geometry[]={width,height,target.origin.x,target.origin.y};
  bool success=BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,0)==0 &&
      BCryptCreateHash(algorithm,&hash,nullptr,0,nullptr,0,0)==0 &&
      BCryptHashData(hash,reinterpret_cast<BYTE*>(geometry),sizeof(geometry),0)==0 &&
      BCryptHashData(hash,pixels.data(),static_cast<ULONG>(pixels.size()),0)==0 &&
      BCryptFinishHash(hash,output,sizeof(output),0)==0;
  if (hash) BCryptDestroyHash(hash);
  if (algorithm) BCryptCloseAlgorithmProvider(algorithm,0);
  if (!success) return false;
  const char* hex="0123456789abcdef";
  for (BYTE b:output) { digest+=hex[b>>4]; digest+=hex[b&15]; }
  return true;
}

static bool unobstructed(const Target& target, POINT start, POINT end) {
  // A popup owned by this application may have appeared over the client.
  // PrintWindow omits it, so never click through it into the underlying UI.
  RECT path{std::min(start.x,end.x)+target.origin.x,std::min(start.y,end.y)+target.origin.y,
            std::max(start.x,end.x)+target.origin.x+1,std::max(start.y,end.y)+target.origin.y+1};
  unsigned remaining=1024;
  for (HWND above=GetWindow(target.window,GW_HWNDPREV);above;above=GetWindow(above,GW_HWNDPREV)) {
    DWORD pid=0;
    if (!remaining-- || !GetWindowThreadProcessId(above,&pid)) return false;
    if (pid!=target.pid || !IsWindowVisible(above) || IsIconic(above)) continue;
    RECT rect{}, overlap{};
    if (!GetWindowRect(above,&rect) || IntersectRect(&overlap,&rect,&path)) return false;
  }
  return true;
}

static int dispatch(const Target& target, const wstring& method, POINT start, POINT end,
                    const wstring& option, int amount, bool extended, int first, int second,
                    ULONGLONG deadline) {
  if (method!=L"press" && !target.inside(start)) return 2;
  if (method==L"drag" && !target.inside(end)) return 2;
  if (!target.valid()) return 2;
  auto clearPath=[&]() {
    return method==L"press" || unobstructed(target,start,method==L"drag" ? end : start);
  };
  if (!clearPath()) return 2;
  if (!extended && method!=L"click" && method!=L"drag") {
    auto outcome=windowAction(target.window,start,method,option,amount);
    return outcome==ActionDelivery::Blocked ? 2 : outcome==ActionDelivery::Sent && target.valid() ? 0 : 3;
  }
  auto recipient=[&](POINT& point) -> HWND {
    HWND child=target.window;
    point=start;
    for (int i=0;i<32;i++) {
      HWND next=ChildWindowFromPointEx(child,point,CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT);
      DWORD pid=0;
      if (!next || !GetWindowThreadProcessId(next,&pid) || pid!=target.pid ||
          !IsWindowEnabled(next) || GetAncestor(next,GA_ROOT)!=target.window) return nullptr;
      if (child==next) break;
      if (i==31) return nullptr;
      RECT bounds{};
      if (!ClientToScreen(child,&point) || !ScreenToClient(next,&point) ||
          !GetClientRect(next,&bounds) || !PtInRect(&bounds,point)) return nullptr;
      child=next;
    }
    return child;
  };
  POINT point{};
  HWND child=recipient(point);
  if (!child) return 2;
  auto live=[&]() {
    DWORD pending=0;
    return GetTickCount64()<deadline &&
      PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE),nullptr,0,nullptr,&pending,nullptr) && !pending;
  };
  auto ready=[&]() {
    if (!extended) return target.valid();
    POINT check{};
    DWORD foregroundPid=0;
    if (!GetWindowThreadProcessId(target.foreground,&foregroundPid) || foregroundPid==target.pid ||
        !target.valid() || !owner(target.window,target.pid,target.instance) || !clearPath() ||
        recipient(check)!=child || check.x!=point.x || check.y!=point.y) return false;
    for (int key : {VK_LBUTTON,VK_RBUTTON,VK_MBUTTON,VK_SHIFT,VK_CONTROL,VK_MENU,VK_LWIN,VK_RWIN})
      if (GetAsyncKeyState(key)&0x8000) return false;
    return live();
  };
  if (extended && method==L"scroll") {
    POINT screen=start;
    if (!ClientToScreen(target.window,&screen) || screen.x!=SHORT(screen.x) ||
        screen.y!=SHORT(screen.y)) return 2;
    bool attempted=false;
    for (int axis=0;axis<2;axis++) {
      int distance=axis ? -second : first;
      if (!distance) continue;
      if (!ready()) return attempted ? 3 : 2;
      int delta=(distance<0 ? -1 : 1)*((abs(distance)+119)/120)*WHEEL_DELTA;
      DWORD_PTR ignored;
      attempted=true;
      if (!SendMessageTimeoutW(child,axis ? WM_MOUSEWHEEL : WM_MOUSEHWHEEL,
           MAKEWPARAM(option==L"Shift" ? MK_SHIFT : 0,delta),MAKELPARAM(screen.x,screen.y),
           SMTO_ABORTIFHUNG|SMTO_BLOCK|SMTO_ERRORONEXIT,500,&ignored)) return 3;
    }
    return ready() ? 0 : 3;
  }
  auto send=[&](UINT message,POINT p) {
    DWORD pid=0;
    if (extended && (!target.valid() || !owner(target.window,target.pid,target.instance) ||
        !IsWindowVisible(child) || !IsWindowEnabled(child) ||
        p.x!=SHORT(p.x) || p.y!=SHORT(p.y))) return false;
    if (!GetWindowThreadProcessId(child,&pid) || pid!=target.pid ||
        GetAncestor(child,GA_ROOT)!=target.window) return false;
    DWORD_PTR result;
    return SendMessageTimeoutW(child,message,message==WM_LBUTTONUP?0:MK_LBUTTON,
      MAKELPARAM(p.x,p.y),SMTO_ABORTIFHUNG|SMTO_BLOCK|SMTO_ERRORONEXIT,500,&result)!=0;
  };
  if (!ready()) return 2;
  // A slow capture must not consume the motion budget and leave a drag
  // half delivered. Reserve time for the requested delay and button-up.
  if (extended && GetTickCount64()+first+second+500>=deadline) return 2;
  if (!send(WM_LBUTTONDOWN,point)) return 3;
  auto waitUntil=[&](ULONGLONG due) {
    for (;;) {
      if (!live()) return false;
      auto now=GetTickCount64();
      if (now>=due) return ready();
      Sleep(DWORD(std::min<ULONGLONG>(10,due-now)));
    }
  };
  POINT last=point;
  bool ok=true;
  if (method==L"drag") {
    auto began=GetTickCount64();
    for (int i=1;i<=12;i++) {
      POINT p{point.x+(end.x-start.x)*i/12,point.y+(end.y-start.y)*i/12};
      if (!(extended ? waitUntil(began+first*i/12) : target.valid()) ||
          !send(WM_MOUSEMOVE,p)) {ok=false;break;}
      last=p;
      if (!extended) Sleep(10);
    }
    if (extended && ok) ok=waitUntil(GetTickCount64()+second);
  }
  // Release only the exact same recipient, including on partial delivery.
  return send(WM_LBUTTONUP,last) && ok && ready() ? 0 : 3;
}

static bool number(const wchar_t* text, unsigned long long max, unsigned long long& out) {
  if (!*text || wcsspn(text,L"0123456789")!=wcslen(text)) return false;
  errno=0;
  out=_wcstoui64(text,nullptr,10);
  return !errno && out<=max;
}

// Only standard, directly hosted push buttons. Never synthesize a pair of
// clicks or let the BUTTON fallback treat a double click as a button-down.
static std::string fingerprint(const wstring& value) {
  BCRYPT_ALG_HANDLE provider=nullptr;
  BYTE hash[32]{};
  if (BCryptOpenAlgorithmProvider(&provider,BCRYPT_SHA256_ALGORITHM,nullptr,0)!=0) return {};
  auto status=BCryptHash(provider,nullptr,0,reinterpret_cast<BYTE*>(const_cast<wchar_t*>(value.data())),
                         ULONG(value.size()*sizeof(wchar_t)),hash,sizeof(hash));
  BCryptCloseAlgorithmProvider(provider,0);
  if (status!=0) return {};
  std::string result;
  const char* hex="0123456789abcdef";
  for (auto b:hash) { result+=hex[b>>4]; result+=hex[b&15]; }
  return result;
}

static int buttonAction(const Target& target, const wstring& method, wchar_t** argv,
                        const std::string& image) {
  LONG pos[4]{};
  for (int i=0;i<4;i++) {
    const wchar_t* text=argv[7+i];
    bool negative=i<2 && *text==L'-';
    unsigned long long magnitude;
    if (!number(text+negative,i<2 ? 32767 : 4096,magnitude)) return 2;
    pos[i]=LONG(magnitude)*(negative ? -1 : 1);
  }
  if (pos[2]<2 || pos[3]<2 || wcscmp(argv[12],L"0")) return 2;
  RECT expected{pos[0],pos[1],pos[0]+pos[2],pos[1]+pos[3]};
  POINT screen{pos[0]+pos[2]/2,pos[1]+pos[3]/2}, client=screen;
  if (!ScreenToClient(target.window,&client) || !target.inside(client) ||
      screen.x!=SHORT(screen.x) || screen.y!=SHORT(screen.y)) return 2;
  HWND child=ChildWindowFromPointEx(target.window,client,CWP_SKIPINVISIBLE|CWP_SKIPTRANSPARENT);
  const bool dbl=method==L"button-doubleClick";
  auto matches=[&]() {
    DWORD pid=0, front=0;
    RECT bounds{};
    wchar_t cls[32]{};
    auto style=GetWindowLongPtrW(child,GWL_STYLE);
    if (!child || child==target.window || !target.valid() || !unobstructed(target,client,client) ||
        !GetWindowThreadProcessId(target.foreground,&front) || front==target.pid ||
        !GetWindowThreadProcessId(child,&pid) || pid!=target.pid || GetParent(child)!=target.window ||
        !IsWindowEnabled(child) || !IsWindowVisible(child) ||
        !GetWindowRect(child,&bounds) || !EqualRect(&expected,&bounds) ||
        !GetClassNameW(child,cls,32) || _wcsicmp(cls,L"Button") ||
        (style&BS_TYPEMASK)!=BS_PUSHBUTTON ||
        (dbl && (!(style&BS_NOTIFY) || !(GetClassLongPtrW(child,GCL_STYLE)&CS_DBLCLKS))) ||
        ChildWindowFromPointEx(target.window,client,CWP_SKIPINVISIBLE|CWP_SKIPTRANSPARENT)!=child)
      return false;
    for (int key : {VK_LBUTTON,VK_RBUTTON,VK_MBUTTON,VK_SHIFT,VK_CONTROL,VK_MENU,VK_LWIN,VK_RWIN})
      if (GetAsyncKeyState(key)&0x8000) return false;
    return true;
  };
  if (!matches()) return 2;
  ComPtr<IUIAutomation2> api;
  ComPtr<IUIAutomationElement> element;
  UIA_HWND actual{};
  CONTROLTYPEID type=0;
  BOOL enabled=FALSE, password=TRUE, offscreen=TRUE;
  RECT bounds{};
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation8,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&api))) ||
      !api || FAILED(api->put_AutoSetFocus(FALSE)) || FAILED(api->ElementFromHandle(child,&element)) ||
      !element || FAILED(element->get_CurrentNativeWindowHandle(&actual)) || actual!=child ||
      FAILED(element->get_CurrentControlType(&type)) || type!=UIA_ButtonControlTypeId ||
      FAILED(element->get_CurrentBoundingRectangle(&bounds)) || !EqualRect(&expected,&bounds) ||
      FAILED(element->get_CurrentIsEnabled(&enabled)) || !enabled ||
      FAILED(element->get_CurrentIsPassword(&password)) || password ||
      FAILED(element->get_CurrentIsOffscreen(&offscreen)) || offscreen) return 2;
  BSTR id=nullptr, name=nullptr;
  bool read=SUCCEEDED(element->get_CurrentAutomationId(&id)) && id &&
            SUCCEEDED(element->get_CurrentName(&name)) && name &&
            SysStringLen(id)<=9 && SysStringLen(name)<=160;
  wstring identity;
  if (read) {
    identity.assign(id,SysStringLen(id));
    read=identity==std::to_wstring(GetDlgCtrlID(child)) && GetDlgCtrlID(child)>0;
    identity.push_back(0);
    identity.append(name,SysStringLen(name));
  }
  SysFreeString(id);
  SysFreeString(name);
  const auto hash=fingerprint(identity);
  if (!read || hash.empty() || wstring(hash.begin(),hash.end())!=argv[11]) return 2;
  const auto seal=fingerprint(method+L":"+std::to_wstring(UINT_PTR(child))+L":"+
                              wstring(image.begin(),image.end())+L":"+identity);
  if (seal.empty() || !matches()) return 2;
  if (!wcscmp(argv[6],L"-"))
    return fwrite(seal.data(),1,seal.size(),stdout)==seal.size() ? 0 : 2;
  POINT point=screen;
  if (wstring(seal.begin(),seal.end())!=argv[6] || !ScreenToClient(child,&point) ||
      ChildWindowFromPointEx(child,point,CWP_SKIPINVISIBLE|CWP_SKIPTRANSPARENT)!=child ||
      !matches()) return 2;
  DWORD_PTR ignored;
  return SendMessageTimeoutW(child,dbl ? WM_LBUTTONDBLCLK : WM_CONTEXTMENU,
      dbl ? MK_LBUTTON : WPARAM(child),
      dbl ? MAKELPARAM(point.x,point.y) : MAKELPARAM(screen.x,screen.y),
      SMTO_ABORTIFHUNG|SMTO_BLOCK|SMTO_ERRORONEXIT,500,&ignored) && target.valid() ? 0 : 3;
}

static int execute(int argc, wchar_t** argv) {
  const auto deadline=GetTickCount64()+3200;
  if (argc!=6 && argc!=13 && argc!=15) return 2;
  unsigned long long handle,pid;
  if (!number(argv[1],UINTPTR_MAX,handle) || !number(argv[2],MAXDWORD,pid)) return 2;
  Target target{reinterpret_cast<HWND>(handle),static_cast<DWORD>(pid),argv[3],argv[4]};
  const wstring method=argv[5];
  Handle lease;
  if ((method!=L"capture" && !acquire(lease)) || !GetClientRect(target.window,&target.rect) ||
      !ClientToScreen(target.window,&target.origin)) return 2;
  std::vector<BYTE> pixels;
  std::string digest;
  if (!capture(target,pixels,digest)) return 2;
  if (method==L"capture" && argc==6) {
    _setmode(_fileno(stdout),_O_BINARY);
    const LONG dims[]={target.rect.right,target.rect.bottom};
    return fwrite(dims,1,sizeof(dims),stdout)==sizeof(dims) &&
           fwrite(digest.data(),1,64,stdout)==64 &&
           fwrite(pixels.data(),1,pixels.size(),stdout)==pixels.size() ? 0 : 2;
  }
  // Never send application input to the system frame host.
  if (!owner(target.window,target.pid,target.instance)) return 2;
  if (argc==13 && (method==L"button-doubleClick" || method==L"button-rightClick"))
    return buttonAction(target,method,argv,digest);
  if (argc==6 || wstring(digest.begin(),digest.end())!=argv[6]) return 2;
  unsigned long long x,y,tx,ty,amount;
  if (!number(argv[7],4096,x)||!number(argv[8],4096,y)||!number(argv[9],4096,tx)||
      !number(argv[10],4096,ty)||!number(argv[12],2000,amount)) return 2;
  int extra[2]{};
  if (argc==15) {
    if ((wcscmp(argv[11],L"-") && !(method==L"scroll" && !wcscmp(argv[11],L"Shift"))) || amount) return 2;
    for (int i=0;i<2;i++) {
      const wchar_t* text=argv[13+i];
      bool negative=*text==L'-';
      unsigned long long magnitude;
      if (!number(text+negative,2000,magnitude)) return 2;
      extra[i]=int(magnitude)*(negative ? -1 : 1);
    }
    if (method==L"drag") {
      if (extra[0]<120 || extra[0]>1000 || extra[1]<0 || extra[1]>500) return 2;
    } else if (method==L"scroll") {
      int total=abs(extra[0])+abs(extra[1]);
      if (!total || total>2000 || tx || ty) return 2;
    } else return 2;
  }
  return dispatch(target,method,{LONG(x),LONG(y)},{LONG(tx),LONG(ty)},argv[11],int(amount),
                  argc==15,extra[0],extra[1],deadline);
}

int wmain(int argc,wchar_t** argv) {
  if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) ||
      FAILED(CoInitializeEx(nullptr,COINIT_MULTITHREADED))) return 2;
  const int result=execute(argc,argv);
  CoUninitialize();
  return result;
}
