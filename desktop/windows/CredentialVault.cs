using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

// CurrentUser DPAPI. No machine-global decryption, plaintext file, shell
// command, environment variable containing a token or UI prompt.
internal static class CredentialVault
{
    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob { internal int Size; internal IntPtr Data; }
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(ref DataBlob input, string? description, IntPtr entropy,
        IntPtr reserved, IntPtr prompt, uint flags, out DataBlob output);
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(ref DataBlob input, IntPtr description, IntPtr entropy,
        IntPtr reserved, IntPtr prompt, uint flags, out DataBlob output);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);
    private const uint UiForbidden = 1;
    private const string Prefix = "dpapi-v1:";
    private static byte[] Transform(byte[] bytes, bool protect)
    {
        var input = new DataBlob { Size = bytes.Length, Data = Marshal.AllocHGlobal(bytes.Length) };
        DataBlob output = default;
        try {
            Marshal.Copy(bytes, 0, input.Data, bytes.Length);
            bool ok = protect
                ? CryptProtectData(ref input, "KANTON Reception token", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, UiForbidden, out output)
                : CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, UiForbidden, out output);
            if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            if (output.Size <= 0 || output.Size > 100000) throw new InvalidDataException("Invalid vault response");
            byte[] result = new byte[output.Size];
            Marshal.Copy(output.Data, result, 0, result.Length);
            return result;
        } finally {
            for (int i=0; i<input.Size; i++) Marshal.WriteByte(input.Data, i, 0);
            Marshal.FreeHGlobal(input.Data);
            if (output.Data != IntPtr.Zero) {
                if (output.Size > 0 && output.Size <= 100000)
                    for (int i=0; i<output.Size; i++) Marshal.WriteByte(output.Data, i, 0);
                LocalFree(output.Data);
            }
        }
    }
    internal static int Run(string operation)
    {
        byte[]? raw = null, input = null, transformed = null, response = null;
        try {
            using var source = Console.OpenStandardInput();
            using var buffer = new MemoryStream();
            byte[] chunk = new byte[4096];
            try {
                int count;
                while ((count = source.Read(chunk, 0, chunk.Length)) > 0) {
                    if (buffer.Length + count > 100000) return 2;
                    buffer.Write(chunk, 0, count);
                }
            } finally { CryptographicOperations.ZeroMemory(chunk); }
            raw = buffer.ToArray();
            if (raw.Length == 0) return 2;
            bool protect = operation == "--protect-token";
            if (protect) input = raw;
            else {
                string encoded = Encoding.UTF8.GetString(raw);
                if (!encoded.StartsWith(Prefix, StringComparison.Ordinal)) return 2;
                input = Convert.FromBase64String(encoded[Prefix.Length..]);
            }
            transformed = Transform(input, protect);
            response = protect ? Encoding.UTF8.GetBytes(Prefix + Convert.ToBase64String(transformed)) : transformed;
            using var target = Console.OpenStandardOutput();
            target.Write(response); target.Flush();
            return 0;
        } catch (System.ComponentModel.Win32Exception e) {
            // Diagnostic status only. No input or output token is logged.
            return e.NativeErrorCode == 0 ? 3 : 4;
        } catch { return 3; }
        finally {
            foreach (var bytes in new[] { raw, input, transformed, response })
                if (bytes is not null) CryptographicOperations.ZeroMemory(bytes);
        }
    }
}
