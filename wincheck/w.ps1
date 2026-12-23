param($cmd,$a,$b)
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class W{
[DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
[DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
delegate bool P(IntPtr h,IntPtr l);[DllImport("user32.dll")]static extern bool EnumWindows(P p,IntPtr l);
[DllImport("user32.dll")]static extern bool MoveWindow(IntPtr h,int x,int y,int w,int t,bool r);
[DllImport("user32.dll")]static extern bool SetCursorPos(int x,int y);
[DllImport("user32.dll")]static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e);
[DllImport("user32.dll")]static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);
public static string T(IntPtr h){var s=new StringBuilder(200);GetWindowText(h,s,200);return s.ToString();}
public static string Fg(){return T(GetForegroundWindow());}
public static List<string> Z(){var r=new List<string>();EnumWindows((h,l)=>{if(IsWindowVisible(h)&&T(h)!="")r.Add(T(h));return true;},IntPtr.Zero);return r;}
public static void Mv(string t,int x,int y,int w,int g){EnumWindows((h,l)=>{if(IsWindowVisible(h)&&T(h).Contains(t))MoveWindow(h,x,y,w,g,true);return true;},IntPtr.Zero);}
public static void Click(int x,int y){SetCursorPos(x,y);System.Threading.Thread.Sleep(100);mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);}
public static void Keys(params byte[] k){foreach(var v in k)keybd_event(v,0,0,UIntPtr.Zero);for(int i=k.Length-1;i>=0;i--)keybd_event(k[i],0,2,UIntPtr.Zero);}
}
'@
switch($cmd){ 'fg'{[W]::Fg()} 'z'{[W]::Z() -join ' | '} 'mv'{[W]::Mv('Notepad',300,100,650,500)} 'click'{[W]::Click([int]$a,[int]$b)} 'quick'{[W]::Keys(0x11,0x12,0x4E)} }
