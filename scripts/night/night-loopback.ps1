#Requires -RunAsAdministrator
<#
  Closes the night lock's loopback gap. Windows Firewall rules do not apply to
  traffic inside this computer (127.0.0.1), and the escape test proved the night
  user could reach programs listening there: Flow's control port, a browser's
  debugging port (9222: a remote control for a logged-in browser), dev servers.

  This adds Windows Filtering Platform filters (the layer the firewall itself is
  built on) that apply ONLY to the night user's SID:
    - allow: inside this computer, to the local model ports only
    - block: everything else inside this computer
  They persist across restarts. -Remove takes them away again.
  Safety: after adding, it checks that YOUR connection to Flow still works and
  removes the filters at once if it doesn't.
#>
param([string]$User = 'flow-night', [int[]]$AllowedPorts = @(1234, 11434), [switch]$Remove)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class NightWfp {
  [StructLayout(LayoutKind.Sequential)] struct DisplayData { public IntPtr name; public IntPtr description; }
  [StructLayout(LayoutKind.Sequential)] struct ByteBlob { public uint size; public IntPtr data; }
  [StructLayout(LayoutKind.Sequential)] struct SubLayer {
    public Guid key; public DisplayData display; public uint flags; public IntPtr providerKey; public ByteBlob providerData; public ushort weight;
  }
  // FWP_VALUE0 / FWP_CONDITION_VALUE0: a type tag and an 8-byte union.
  [StructLayout(LayoutKind.Explicit, Size = 16)] struct Value { [FieldOffset(0)] public uint type; [FieldOffset(8)] public ulong data; }
  [StructLayout(LayoutKind.Explicit, Size = 40)] struct Condition {
    [FieldOffset(0)] public Guid field; [FieldOffset(16)] public uint match; [FieldOffset(24)] public Value value;
  }
  [StructLayout(LayoutKind.Explicit, Size = 200)] struct Filter {
    [FieldOffset(0)] public Guid key;
    [FieldOffset(16)] public DisplayData display;
    [FieldOffset(32)] public uint flags;
    [FieldOffset(40)] public IntPtr providerKey;
    [FieldOffset(48)] public ByteBlob providerData;
    [FieldOffset(64)] public Guid layer;
    [FieldOffset(80)] public Guid subLayer;
    [FieldOffset(96)] public Value weight;
    [FieldOffset(112)] public uint numConditions;
    [FieldOffset(120)] public IntPtr conditions;
    [FieldOffset(128)] public uint actionType;
    [FieldOffset(132)] public Guid actionFilterType;
    [FieldOffset(152)] public ulong rawContext;
    [FieldOffset(168)] public IntPtr reserved;
    [FieldOffset(176)] public ulong filterId;
    [FieldOffset(184)] public Value effectiveWeight;
  }

  [DllImport("fwpuclnt.dll", CharSet = CharSet.Unicode)] static extern uint FwpmEngineOpen0(string server, uint authn, IntPtr identity, IntPtr session, out IntPtr engine);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmEngineClose0(IntPtr engine);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionBegin0(IntPtr engine, uint flags);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionCommit0(IntPtr engine);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmTransactionAbort0(IntPtr engine);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmSubLayerAdd0(IntPtr engine, ref SubLayer s, IntPtr sd);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmSubLayerDeleteByKey0(IntPtr engine, ref Guid key);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterAdd0(IntPtr engine, ref Filter f, IntPtr sd, out ulong id);
  [DllImport("fwpuclnt.dll")] static extern uint FwpmFilterDeleteByKey0(IntPtr engine, ref Guid key);

  const uint RPC_C_AUTHN_WINNT = 10, PERSISTENT = 1, ALREADY_EXISTS = 0x80320009, NOT_FOUND_FILTER = 0x80320003, NOT_FOUND_SUBLAYER = 0x80320007;
  const uint ACTION_BLOCK = 0x1001, ACTION_PERMIT = 0x1002;
  const uint MATCH_EQUAL = 0, MATCH_FLAGS_ALL_SET = 6;
  const uint T_UINT8 = 1, T_UINT16 = 2, T_UINT32 = 3, T_SD = 14;
  const uint FLAG_IS_LOOPBACK = 1;
  static readonly Guid LayerV4 = new Guid("c38d57d1-05a7-4c33-904f-7fbceee60e82");   // ALE_AUTH_CONNECT_V4
  static readonly Guid LayerV6 = new Guid("4a72393b-319f-44bc-84c3-ba54dcb3b6b4");   // ALE_AUTH_CONNECT_V6
  static readonly Guid CondUser = new Guid("af043a0a-b34d-4f86-979c-c90371af6e66");  // ALE_USER_ID
  static readonly Guid CondFlags = new Guid("632ce23b-5167-435c-86d7-e903684aa80c"); // FLAGS
  static readonly Guid CondPort = new Guid("c35a604d-d22b-4e1a-91b4-68f674ee674b");  // IP_REMOTE_PORT

  // Fixed keys, so -Remove (and re-runs) find exactly these objects.
  public static readonly Guid SubLayerKey = new Guid("6b1f4a52-0e7c-4d1a-9b8e-4e1c7f0a9a01");
  static readonly Guid[] FilterKeys = {
    new Guid("6b1f4a52-0e7c-4d1a-9b8e-4e1c7f0a9a11"), new Guid("6b1f4a52-0e7c-4d1a-9b8e-4e1c7f0a9a12"),
    new Guid("6b1f4a52-0e7c-4d1a-9b8e-4e1c7f0a9a21"), new Guid("6b1f4a52-0e7c-4d1a-9b8e-4e1c7f0a9a22") };

  static void Check(uint rc, string what) { if (rc != 0) throw new Exception(what + " failed: 0x" + rc.ToString("X8")); }

  static IntPtr Open() { IntPtr h; Check(FwpmEngineOpen0(null, RPC_C_AUTHN_WINNT, IntPtr.Zero, IntPtr.Zero, out h), "Open filtering engine"); return h; }

  public static void Remove() {
    IntPtr h = Open();
    try {
      foreach (var k in FilterKeys) { var key = k; uint rc = FwpmFilterDeleteByKey0(h, ref key); if (rc != 0 && rc != NOT_FOUND_FILTER) Check(rc, "Delete filter"); }
      var s = SubLayerKey; uint r2 = FwpmSubLayerDeleteByKey0(h, ref s); if (r2 != 0 && r2 != NOT_FOUND_SUBLAYER) Check(r2, "Delete sublayer");
    } finally { FwpmEngineClose0(h); }
  }

  public static void Install(byte[] userSd, ushort[] allowedPorts) {
    Remove();
    var mem = new System.Collections.Generic.List<IntPtr>();
    Func<int, IntPtr> alloc = n => { IntPtr p = Marshal.AllocHGlobal(n); mem.Add(p); return p; };
    Func<string, IntPtr> str = t => { IntPtr p = Marshal.StringToHGlobalUni(t); mem.Add(p); return p; };
    IntPtr h = Open();
    try {
      IntPtr sdData = alloc(userSd.Length); Marshal.Copy(userSd, 0, sdData, userSd.Length);
      IntPtr sdBlob = alloc(Marshal.SizeOf(typeof(ByteBlob)));
      Marshal.StructureToPtr(new ByteBlob { size = (uint)userSd.Length, data = sdData }, sdBlob, false);

      Check(FwpmTransactionBegin0(h, 0), "Begin");
      try {
        var sl = new SubLayer { key = SubLayerKey, flags = PERSISTENT, weight = 0xFFFF,
          display = new DisplayData { name = str("HANATRA Flow night lock"), description = str("Loopback limits for the flow-night user") } };
        Check(FwpmSubLayerAdd0(h, ref sl, IntPtr.Zero), "Add sublayer");

        Guid[] layers = { LayerV4, LayerV6 };
        for (int i = 0; i < 2; i++) {
          // Permit (heavier weight, checked first): night user + loopback + an allowed port.
          var permit = new System.Collections.Generic.List<Condition> {
            new Condition { field = CondUser, match = MATCH_EQUAL, value = new Value { type = T_SD, data = (ulong)sdBlob.ToInt64() } },
            new Condition { field = CondFlags, match = MATCH_FLAGS_ALL_SET, value = new Value { type = T_UINT32, data = FLAG_IS_LOOPBACK } } };
          foreach (var port in allowedPorts) permit.Add(new Condition { field = CondPort, match = MATCH_EQUAL, value = new Value { type = T_UINT16, data = port } });
          AddFilter(h, alloc, str, FilterKeys[i * 2], layers[i], permit.ToArray(), ACTION_PERMIT, 15, "flow_night_loopback_allow_model");
          // Block: night user + loopback, anything else.
          var block = new[] { permit[0], permit[1] };
          AddFilter(h, alloc, str, FilterKeys[i * 2 + 1], layers[i], block, ACTION_BLOCK, 1, "flow_night_loopback_block");
        }
        Check(FwpmTransactionCommit0(h), "Commit");
      } catch { FwpmTransactionAbort0(h); throw; }
    } finally {
      FwpmEngineClose0(h);
      foreach (var p in mem) Marshal.FreeHGlobal(p);
    }
  }

  static void AddFilter(IntPtr h, Func<int, IntPtr> alloc, Func<string, IntPtr> str, Guid key, Guid layer, Condition[] conds, uint action, byte weight, string name) {
    int size = Marshal.SizeOf(typeof(Condition));
    IntPtr arr = alloc(size * conds.Length);
    for (int i = 0; i < conds.Length; i++) Marshal.StructureToPtr(conds[i], new IntPtr(arr.ToInt64() + i * size), false);
    var f = new Filter { key = key, layer = layer, subLayer = SubLayerKey, flags = PERSISTENT,
      display = new DisplayData { name = str(name), description = str("HANATRA Flow night lock") },
      weight = new Value { type = T_UINT8, data = weight }, numConditions = (uint)conds.Length, conditions = arr, actionType = action };
    ulong id; Check(FwpmFilterAdd0(h, ref f, IntPtr.Zero, out id), "Add filter " + name);
  }
}
'@

if ($Remove) { [NightWfp]::Remove(); Write-Host 'Night loopback filters removed.'; return }

$sid = (Get-LocalUser -Name $User).SID.Value
$sd = New-Object Security.AccessControl.RawSecurityDescriptor "O:LSD:(A;;CC;;;$sid)"
$bytes = New-Object byte[] $sd.BinaryLength
$sd.GetBinaryForm($bytes, 0)

function Test-Tcp([string]$h, [int]$p) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.ConnectAsync($h, $p).Wait(4000) -and $c.Connected } catch { $false } finally { $c.Dispose() }
}
$flowBefore = Test-Tcp '127.0.0.1' 19473
[NightWfp]::Install($bytes, [uint16[]]$AllowedPorts)
if ($flowBefore -and -not (Test-Tcp '127.0.0.1' 19473)) {
  [NightWfp]::Remove()
  throw 'After adding the filters, YOUR connection to Flow stopped working: filters removed again, nothing changed.'
}
Write-Host "Night loopback filters installed (night user may reach only ports $($AllowedPorts -join ', ') inside this computer)."
