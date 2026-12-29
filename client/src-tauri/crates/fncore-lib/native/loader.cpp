// loader.cpp — 注入宿主内的托管 DLL，负责加载 fncore.dll 并调用 fn_start / fn_stop。
// 编译：cl /LD /std:c++17 /EHsc /O2 loader.cpp /link fncore.lib user32.lib advapi32.lib
// 可选：加 /DFN_PEB_UNLINK 开启自身 PEB 摘链与 DOS/PE 头擦除。
#include <windows.h>
#include <string>
#include <stdlib.h>
#include "fncore.h"

typedef int (__cdecl *fn_start_t)(const wchar_t*, const wchar_t*, unsigned short, bool);
typedef int (__cdecl *fn_stop_t)();

static HANDLE g_stop = nullptr;
static std::wstring g_deploy_dir;

#ifdef FN_PEB_UNLINK
// 仅限 x64：把本 DLL 从 PEB 三个模块链摘除并擦除 DOS/PE 头，降低进程模块列表可见性。
static void unlink_self_from_peb(HMODULE self) {
#ifdef _M_X64
    auto peb = reinterpret_cast<BYTE*>(__readgsqword(0x60));
    if (!peb) return;
    auto ldr = *reinterpret_cast<BYTE**>(peb + 0x18);
    if (!ldr) return;
    constexpr size_t kLoadOrder = 0x10;
    constexpr size_t kMemoryOrder = 0x20;
    constexpr size_t kInitOrder = 0x30;
    constexpr size_t kDllBase = 0x30;
    for (size_t list_offset : {kLoadOrder, kMemoryOrder, kInitOrder}) {
        BYTE* head = ldr + list_offset;
        for (BYTE* entry = *reinterpret_cast<BYTE**>(head);
             entry && entry != head;
             entry = *reinterpret_cast<BYTE**>(entry)) {
            BYTE* base = *reinterpret_cast<BYTE**>(entry + kDllBase);
            if (base != reinterpret_cast<BYTE*>(self)) continue;
            BYTE* prev = *reinterpret_cast<BYTE**>(entry);
            BYTE* next = *reinterpret_cast<BYTE**>(entry + sizeof(void*));
            *reinterpret_cast<BYTE**>(prev + sizeof(void*)) = next;
            *reinterpret_cast<BYTE**>(next) = prev;
            break;
        }
    }
    DWORD old = 0;
    if (VirtualProtect(self, 0x1000, PAGE_READWRITE, &old)) {
        SecureZeroMemory(self, 0x1000);
        VirtualProtect(self, 0x1000, old, &old);
    }
#endif
}
#endif

static DWORD WINAPI host_thread(LPVOID) {
    SetDllDirectoryW(g_deploy_dir.c_str());
    SetCurrentDirectoryW(g_deploy_dir.c_str());
    HMODULE core = LoadLibraryW((g_deploy_dir + L"\\fncore.dll").c_str());
    if (!core) return 1;
    auto fn_start = reinterpret_cast<fn_start_t>(GetProcAddress(core, "fn_start"));
    auto fn_stop = reinterpret_cast<fn_stop_t>(GetProcAddress(core, "fn_stop"));
    if (!fn_start || !fn_stop) return 2;
    unsigned short port = 18731;
    if (const wchar_t* env_port = _wgetenv(L"FN_WEB_PORT")) {
        unsigned long parsed = wcstoul(env_port, nullptr, 10);
        if (parsed > 0 && parsed <= 65535) port = static_cast<unsigned short>(parsed);
    }
    int rc = fn_start(g_deploy_dir.c_str(), g_deploy_dir.c_str(), port, false);
    WaitForSingleObject(g_stop, INFINITE);
    fn_stop();
    FreeLibrary(core);
    return rc;
}

BOOL APIENTRY DllMain(HMODULE h, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(h);
        wchar_t buf[MAX_PATH]{};
        GetModuleFileNameW(h, buf, MAX_PATH);
        std::wstring p(buf);
        size_t pos = p.find_last_of(L"\\/");
        g_deploy_dir = pos == std::wstring::npos ? p : p.substr(0, pos);
#ifdef FN_PEB_UNLINK
        // Unlink only after capturing the module path: GetModuleFileNameW needs the PEB entry.
        unlink_self_from_peb(h);
#endif
        g_stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        CreateThread(nullptr, 0, host_thread, nullptr, 0, nullptr);
    } else if (reason == DLL_PROCESS_DETACH) {
        if (g_stop) { SetEvent(g_stop); CloseHandle(g_stop); g_stop = nullptr; }
    }
    return TRUE;
}
