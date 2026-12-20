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

static int dispatch(const Target& target, const wstring& method, POINT start, POINT end,
                    const wstring& option, int amount) {
  if (method!=L"press" && !target.inside(start)) return 2;
  if (method==L"drag" && !target.inside(end)) return 2;
  if (!target.valid()) return 2;
  // A popup owned by this application may have appeared over the client.
  // PrintWindow omits it, so never click through it into the underlying UI.
  if (method!=L"press") {
    if (method!=L"drag") end=start;
    RECT path{std::min(start.x,end.x)+target.origin.x,std::min(start.y,end.y)+target.origin.y,
              std::max(start.x,end.x)+target.origin.x+1,std::max(start.y,end.y)+target.origin.y+1};
    unsigned remaining=1024;
    for (HWND above=GetWindow(target.window,GW_HWNDPREV);above;above=GetWindow(above,GW_HWNDPREV)) {
      DWORD pid=0;
      if (!remaining-- || !GetWindowThreadProcessId(above,&pid)) return 2;
      if (pid!=target.pid || !IsWindowVisible(above) || IsIconic(above)) continue;
      RECT rect{}, overlap{};
      if (!GetWindowRect(above,&rect) || IntersectRect(&overlap,&rect,&path)) return 2;
    }
  }
  if (method!=L"click" && method!=L"drag") {
    auto outcome=windowAction(target.window,start,method,option,amount);
    return outcome==ActionDelivery::Blocked ? 2 : outcome==ActionDelivery::Sent && target.valid() ? 0 : 3;
  }
  HWND child=target.window;
  POINT point=start;
  for (int i=0;i<32;i++) {
    HWND next=ChildWindowFromPointEx(child,point,CWP_SKIPINVISIBLE | CWP_SKIPTRANSPARENT);
    DWORD pid=0;
    if (!next || !GetWindowThreadProcessId(next,&pid) || pid!=target.pid ||
        !IsWindowEnabled(next) || GetAncestor(next,GA_ROOT)!=target.window) return 2;
    if (child==next) break;
    if (i==31) return 2;
    MapWindowPoints(child,next,&point,1);
    child=next;
  }
  auto send=[&](UINT message,POINT p) {
    DWORD pid=0;
    if (!GetWindowThreadProcessId(child,&pid) || pid!=target.pid ||
        GetAncestor(child,GA_ROOT)!=target.window) return false;
    DWORD_PTR result;
    return SendMessageTimeoutW(child,message,message==WM_LBUTTONUP?0:MK_LBUTTON,
      MAKELPARAM(p.x,p.y),SMTO_ABORTIFHUNG|SMTO_BLOCK|SMTO_ERRORONEXIT,500,&result)!=0;
  };
  if (!target.valid()) return 2;
  if (!send(WM_LBUTTONDOWN,point)) return 3;
  POINT last=point;
  bool ok=true;
  if (method==L"drag") {
    for (int i=1;i<=12;i++) {
      POINT p{point.x+(end.x-start.x)*i/12,point.y+(end.y-start.y)*i/12};
      if (!target.valid() || !send(WM_MOUSEMOVE,p)) {ok=false;break;}
      last=p;
      Sleep(10);
    }
  }
  // Release only the exact same recipient, including on partial delivery.
  return send(WM_LBUTTONUP,last) && ok && target.valid() ? 0 : 3;
}

static bool number(const wchar_t* text, unsigned long long max, unsigned long long& out) {
  if (!*text || wcsspn(text,L"0123456789")!=wcslen(text)) return false;
  errno=0;
  out=_wcstoui64(text,nullptr,10);
  return !errno && out<=max;
}

static int execute(int argc, wchar_t** argv) {
  if (argc!=6 && argc!=13) return 2;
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
  if (argc!=13 || wstring(digest.begin(),digest.end())!=argv[6]) return 2;
  unsigned long long x,y,tx,ty,amount;
  if (!number(argv[7],4096,x)||!number(argv[8],4096,y)||!number(argv[9],4096,tx)||
      !number(argv[10],4096,ty)||!number(argv[12],2000,amount)) return 2;
  return dispatch(target,method,{LONG(x),LONG(y)},{LONG(tx),LONG(ty)},argv[11],int(amount));
}

int wmain(int argc,wchar_t** argv) {
  if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) ||
      FAILED(CoInitializeEx(nullptr,COINIT_MULTITHREADED))) return 2;
  const int result=execute(argc,argv);
  CoUninitialize();
  return result;
}
