param([int]$ProcessId, [int]$Show = 0)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public class StageTest {
 public delegate bool Each(IntPtr w,IntPtr arg);
 [DllImport("user32.dll")] public static extern bool EnumWindows(Each cb,IntPtr a);
 [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, Each cb,IntPtr a);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out int pid);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w,[Out] int[] rect);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr w,[In,Out] int[] xy);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr w,System.Text.StringBuilder b,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr w,System.Text.StringBuilder b,int n);
 public List<string> titles=new List<string>();
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w, int how);
 public int count;
 public List<int[]> children=new List<int[]>();
 public StageTest(int process, int show) {
 EnumWindows((w,_)=>{
 int pid;GetWindowThreadProcessId(w,out pid);
 if(pid!=process||!IsWindowVisible(w))return true;
 var name=new System.Text.StringBuilder(255);GetClassName(w,name,255);
 var title=new System.Text.StringBuilder(255);GetWindowText(w,title,255);
 int[] box=new int[4];GetWindowRect(w,box);
 titles.Add(name+" "+title+" "+string.Join(",",box));
 if(name.ToString()=="Tao Thread Event Target")return true;
 count++;
 if(show!=0)ShowWindowAsync(w,show);
 int[] pt=new int[2];ClientToScreen(w,pt);
 EnumChildWindows(w,(c,arg)=>{
 int[] r=new int[4];GetWindowRect(c,r);
 if(IsWindowVisible(c))children.Add(new int[]{r[0]-pt[0],r[1]-pt[1],r[2]-r[0],r[3]-r[1]});
 return true;},IntPtr.Zero);
 return true;},IntPtr.Zero);
 }
}
"@
[StageTest]::new($ProcessId, $Show) | ConvertTo-Json -Depth 5 -Compress
