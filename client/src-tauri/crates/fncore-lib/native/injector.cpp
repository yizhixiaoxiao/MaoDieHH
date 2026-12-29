// injector.cpp — 中性名宿主注入器（支持 --launch 挂起早期注入与 --attach 附加已运行宿主）。
// 编译：cl /std:c++17 /EHsc /O2 injector.cpp /link user32.lib advapi32.lib
#include <windows.h>
#include <tlhelp32.h>
#include <stdio.h>
#include <string>
#include <vector>

static bool enable_debug_privilege() {
    HANDLE tok = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &tok)) return false;
    LUID luid{};
    if (!LookupPrivilegeValueW(nullptr, SE_DEBUG_NAME, &luid)) { CloseHandle(tok); return false; }
    TOKEN_PRIVILEGES tp{};
    tp.PrivilegeCount = 1;
    tp.Privileges[0].Luid = luid;
    tp.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
    BOOL ok = AdjustTokenPrivileges(tok, FALSE, &tp, sizeof(tp), nullptr, nullptr);
    DWORD err = GetLastError();
    CloseHandle(tok);
    return ok && err == ERROR_SUCCESS;
}

static DWORD find_process_by_name(const std::wstring& name) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    PROCESSENTRY32W pe{}; pe.dwSize = sizeof(pe);
    DWORD pid = 0;
    if (Process32FirstW(snap, &pe)) {
        do {
            if (_wcsicmp(pe.szExeFile, name.c_str()) == 0) { pid = pe.th32ProcessID; break; }
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return pid;
}

static bool inject_dll(HANDLE proc, const std::wstring& dll_abs) {
    if (!proc) return false;
    SIZE_T bytes = (dll_abs.size() + 1) * sizeof(wchar_t);
    LPVOID remote = VirtualAllocEx(proc, nullptr, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!remote) return false;
    if (!WriteProcessMemory(proc, remote, dll_abs.c_str(), bytes, nullptr)) {
        VirtualFreeEx(proc, remote, 0, MEM_RELEASE);
        return false;
    }
    HMODULE k32 = GetModuleHandleW(L"kernel32.dll");
    if (!k32) { VirtualFreeEx(proc, remote, 0, MEM_RELEASE); return false; }
    LPTHREAD_START_ROUTINE load = reinterpret_cast<LPTHREAD_START_ROUTINE>(
        GetProcAddress(k32, "LoadLibraryW"));
    if (!load) { VirtualFreeEx(proc, remote, 0, MEM_RELEASE); return false; }
    HANDLE th = CreateRemoteThread(proc, nullptr, 0, load, remote, 0, nullptr);
    if (!th) { VirtualFreeEx(proc, remote, 0, MEM_RELEASE); return false; }
    WaitForSingleObject(th, 10000);
    DWORD code = 0;
    GetExitCodeThread(th, &code);
    CloseHandle(th);
    VirtualFreeEx(proc, remote, 0, MEM_RELEASE);
    return code != 0;
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 4) {
        fwprintf(stderr, L"usage: injector.exe --launch|--attach <HOST_EXE> <DLL_ABS> [HOST_PATH]\n");
        return 1;
    }
    std::wstring mode = argv[1], host = argv[2], dll = argv[3];
    enable_debug_privilege();
    if (mode == L"--launch") {
        if (argc < 5) return 2;
        std::wstring src = argv[4];
        std::vector<wchar_t> cmd(src.begin(), src.end());
        cmd.push_back(L'\0');
        STARTUPINFOW si{}; si.cb = sizeof(si);
        PROCESS_INFORMATION pi{};
        if (!CreateProcessW(src.c_str(), cmd.data(), nullptr, nullptr, FALSE,
                            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                            nullptr, nullptr, &si, &pi)) {
            fwprintf(stderr, L"CreateProcessW failed: %lu\n", GetLastError());
            return 3;
        }
        bool ok = inject_dll(pi.hProcess, dll);
        if (!ok) {
            // 注入失败必须干净回滚，绝不留下挂起进程。
            TerminateProcess(pi.hProcess, 0);
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            fwprintf(stderr, L"inject failed, suspended host terminated\n");
            return 4;
        }
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return 0;
    }
    if (mode == L"--attach") {
        DWORD pid = find_process_by_name(host);
        if (!pid) { fwprintf(stderr, L"host not running: %s\n", host.c_str()); return 5; }
        HANDLE proc = OpenProcess(PROCESS_ALL_ACCESS, FALSE, pid);
        if (!proc) { fwprintf(stderr, L"OpenProcess failed: %lu\n", GetLastError()); return 6; }
        bool ok = inject_dll(proc, dll);
        CloseHandle(proc);
        return ok ? 0 : 7;
    }
    return 8;
}
