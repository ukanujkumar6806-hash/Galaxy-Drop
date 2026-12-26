# Makes a recording with Windows' own voice, to play as the microphone in test/app.live.mjs.
param([string]$Path)
Add-Type -AssemblyName System.Speech
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SetOutputToWaveFile($Path, $format)
$say = New-Object System.Speech.Synthesis.PromptBuilder
$say.AppendBreak([TimeSpan]::FromMilliseconds(500))
$say.AppendText('Open Notepad and write a shopping list with milk, eggs and bread.')
$say.AppendBreak([TimeSpan]::FromSeconds(4))
$say.AppendText('Stop.')
$say.AppendBreak([TimeSpan]::FromSeconds(6))
$voice.Speak($say)
$voice.Dispose()
