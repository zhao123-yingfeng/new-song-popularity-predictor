$ErrorActionPreference = "Stop"
$file = "E:\Documents\Trae-CN\default\商务谈判案例分析_都挺好.pptx"
$out = "E:\Documents\Trae-CN\default\ppt_build\render"
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $out | Out-Null
$ppt = New-Object -ComObject PowerPoint.Application
$pres = $ppt.Presentations.Open($file, $true, $false, $false)
$i = 0
foreach ($slide in $pres.Slides) {
  $i++
  $name = Join-Path $out ("slide-{0:d2}.png" -f $i)
  $slide.Export($name, "PNG", 1600, 900)
  Write-Output $name
}
$pres.Close()
$ppt.Quit()
[System.Runtime.Interopservices.Marshal]::ReleaseComObject($ppt) | Out-Null
