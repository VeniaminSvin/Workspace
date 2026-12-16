using System;
using Microsoft.Win32;

internal static class AssociationTests
{
    private static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    private static void Reject(Action action)
    {
        try { action(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Expected a conflicting registration to be rejected");
    }

    public static void Main()
    {
        var testKey = @"Software\WorkspaceTests-" + Guid.NewGuid().ToString("N");
        try
        {
            using (var root = Registry.CurrentUser.CreateSubKey(testKey))
            {
                const string app = @"C:\Installed\Workspace.exe";
                const string portable = @"C:\Portable\Workspace.exe";
                var id = Associations.Apply(root, app, true);
                var second = Associations.Apply(root, portable, true);
                Require(id != second, "Two copies must not share an ID");
                Associations.Apply(root, app, true);
                var branch = @"Software\" + id;
                using (var key = root.OpenSubKey(branch + @"\Capabilities\FileAssociations"))
                    Require((string)key.GetValue(".xls") == id + ".xls", "Legacy Excel is not registered");
                using (var key = root.OpenSubKey(@"Software\Classes\" + id + @".xls\DefaultIcon"))
                    Require((string)key.GetValue("") == "\"C:\\Installed\\resources\\xlsx.ico\",0", "Wrong XLS icon");
                var doc = @"Software\Classes\" + id + ".docx";
                var command = doc + @"\shell\open\command";
                using (var key = root.OpenSubKey(command, true))
                {
                    var original = key.GetValue("");
                    key.SetValue("", "another program");
                    Reject(() => Associations.Apply(root, app, false));
                    Reject(() => Associations.Apply(root, app, true));
                    Require((string)key.GetValue("") == "another program", "Overwrote foreign command");
                    key.SetValue("", original);
                }
                using (var key = root.OpenSubKey(branch, true))
                {
                    key.SetValue("Executable", portable);
                    Reject(() => Associations.Apply(root, app, false));
                    key.SetValue("Executable", app);
                }
                using (var key = root.OpenSubKey(doc, true)) key.SetValue("Unrelated", "keep");
                Associations.Apply(root, app, false);
                Associations.Apply(root, app, false);
                Require(root.OpenSubKey(branch) == null, "Capabilities not cleaned");
                Require(root.OpenSubKey(command) == null, "Command not cleaned");
                Require(root.OpenSubKey(@"Software\Classes\" + id + ".xls") == null, "XLS class not cleaned");
                using (var key = root.OpenSubKey(doc))
                    Require((string)key.GetValue("Unrelated") == "keep", "Removed unrelated data");
                using (var key = root.OpenSubKey(@"Software\Classes\.docx\OpenWithProgids"))
                {
                    Require(key.GetValue(id + ".docx") == null, "OpenWith not cleaned");
                    Require(key.GetValue(second + ".docx") != null, "Removed the other copy");
                }
                Associations.Apply(root, portable, false);
            }
        }
        finally { Registry.CurrentUser.DeleteSubKeyTree(testKey, false); }
    }
}
