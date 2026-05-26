$lines = Get-Content 'c:\Users\USER\Desktop\delivagh\services\conversationEngine.js'
for ($i = 840; $i -le 890; $i++) {
  $line = $lines[$i]
  Write-Output "$($i+1): $line"
}
