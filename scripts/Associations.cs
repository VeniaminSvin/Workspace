using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

// Shared by the settings dialog and the per-user uninstaller.
internal static class Associations
{
    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int change, uint flags, IntPtr item1, IntPtr item2);

    private sealed class Entry
    {
        public readonly string Path, Name, Value;
        public Entry(string path, string name, string value)
        {
            Path = path;
            Name = name;
            Value = value; // null denotes an empty REG_NONE OpenWithProgids entry.
        }

        public bool Exists(RegistryKey root)
        {
            using (var key = root.OpenSubKey(Path))
            {
                if (key == null) return false;
                var data = key.GetValue(Name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                if (data == null) return false;
                var kind = key.GetValueKind(Name);
                if (Value == null
                    ? kind == RegistryValueKind.None && data is byte[] && ((byte[])data).Length == 0
                    : kind == RegistryValueKind.String && Value == data as string) return true;
                throw new InvalidOperationException("Unexpected registry value: " + Path + "\\" + Name);
            }
        }
    }

    private static string AppId(string exe)
    {
        // Each installed or portable copy owns a different namespace.
        using (var sha = SHA256.Create())
        {
            var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(exe.ToUpperInvariant()));
            return "VSvin.Workspace." + BitConverter.ToString(hash, 0, 8).Replace("-", "");
        }
    }

    private static readonly string[] Formats = { "pdf", "docx", "xlsx", "xls", "csv", "txt", "md", "svg" };

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
    private static extern int AssocQueryString(uint flags, uint query, string ext, string verb, StringBuilder value, ref uint length);

    private static void Status(string exe)
    {
        foreach (var ext in Formats)
        {
            var value = new StringBuilder(32768);
            uint length = (uint)value.Capacity;
            // ASSOCSTR_EXECUTABLE resolves the current user's effective open command.
            if (AssocQueryString(0, 2, "." + ext, "open", value, ref length) == 0 &&
                String.Equals(value.ToString(), exe, StringComparison.OrdinalIgnoreCase))
                Console.WriteLine(ext);
        }
    }

    internal static string Apply(RegistryKey root, string exe, bool register, string[] selected = null)
    {
        var id = AppId(exe);
        var branch = @"Software\" + id;
        var caps = branch + @"\Capabilities";
        var owner = new Entry(branch, "Executable", exe);
        var entries = new List<Entry> {
            owner,
            new Entry(caps, "ApplicationName", "Workspace"),
            new Entry(caps, "ApplicationDescription", "Word, Excel, PDF")
        };
        var classes = new List<string>();
        foreach (var ext in selected ?? Formats)
        {
            var prog = id + "." + ext;
            var key = @"Software\Classes\" + prog;
            classes.Add(key);
            var iconExt = ext == "xls" ? "xlsx" : ext;
            var icon = iconExt == "pdf" || iconExt == "docx" || iconExt == "xlsx"
                ? Path.Combine(Path.GetDirectoryName(exe), "resources", iconExt + ".ico") : exe;
            entries.Add(new Entry(key + @"\shell\open\command", "", "\"" + exe + "\" \"%1\""));
            entries.Add(new Entry(key, "", "Workspace " + ext.ToUpperInvariant()));
            entries.Add(new Entry(key + @"\DefaultIcon", "", "\"" + icon + "\",0"));
            entries.Add(new Entry(@"Software\Classes\." + ext + @"\OpenWithProgids", prog, null));
            entries.Add(new Entry(caps + @"\FileAssociations", "." + ext, prog));
        }
        entries.Add(new Entry(@"Software\RegisteredApplications", id, caps));

        // Validate the owner and every expected value before making any changes.
        var owned = owner.Exists(root);
        foreach (var entry in entries)
            if (entry.Exists(root) && !owned)
                throw new InvalidOperationException("Missing ownership marker: " + branch);
        if (!owned && !register) return id;

        if (register)
        {
            foreach (var entry in entries)
            {
                using (var key = root.CreateSubKey(entry.Path))
                {
                    if (entry.Value == null) key.SetValue(entry.Name, new byte[0], RegistryValueKind.None);
                    else key.SetValue(entry.Name, entry.Value, RegistryValueKind.String);
                }
            }
        }
        else
        {
            // Keep the marker until the end, so an interrupted cleanup can be retried.
            entries.Reverse();
            foreach (var entry in entries)
            {
                if (!entry.Exists(root)) continue;
                using (var key = root.OpenSubKey(entry.Path, true)) key.DeleteValue(entry.Name);
            }
            foreach (var key in classes)
                foreach (var suffix in new[] { @"\shell\open\command", @"\shell\open", @"\shell", @"\DefaultIcon", "" })
                    RemoveEmpty(root, key + suffix);
            RemoveEmpty(root, caps + @"\FileAssociations");
            RemoveEmpty(root, caps);
            RemoveEmpty(root, branch);
        }
        return id;
    }

    private static void RemoveEmpty(RegistryKey root, string path)
    {
        using (var key = root.OpenSubKey(path))
            if (key == null || key.ValueCount != 0 || key.SubKeyCount != 0) return;
        root.DeleteSubKey(path, false);
    }

    private static int Main(string[] args)
    {
        if (args.Length == 0 || (args[0] != "register" && args[0] != "remove" && args[0] != "status")) return 2;
        if (args.Length > 1 && args[0] != "register") return 2;
        var selected = args.Length > 1 ? new List<string>(args).GetRange(1, args.Length - 1).ToArray() : Formats;
        foreach (var ext in selected) if (Array.IndexOf(Formats, ext) < 0) return 2;
        try
        {
            var exe = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "Workspace.exe"));
            if (args[0] == "status") { Status(exe); return 0; }
            if (args[0] == "register" && !File.Exists(exe)) throw new FileNotFoundException(exe);
            var id = Apply(Registry.CurrentUser, exe, args[0] == "register", selected);
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
            Console.WriteLine(id);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
