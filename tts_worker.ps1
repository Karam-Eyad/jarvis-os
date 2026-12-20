# Built-in Windows voice, rendered to WAV in memory; the Jarvis window plays it.
# (Speaking straight to the sound device fails on some PCs and never reports back.)
# stdin: one base64 UTF-8 text per line. stdout: one base64 WAV per line, or "ERROR ...".
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoiceByHints('Male', 'Adult', 0, [System.Globalization.CultureInfo]'en-US')
$voice.Rate = 1
[Console]::Out.WriteLine("READY $($voice.Voice.Name)")

while ($null -ne ($line = [Console]::In.ReadLine())) {
    $stream = New-Object System.IO.MemoryStream
    try {
        $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
        $voice.SetOutputToWaveStream($stream)
        $voice.Speak($text)
        $voice.SetOutputToNull()
        [Console]::Out.WriteLine([Convert]::ToBase64String($stream.ToArray()))
    } catch {
        [Console]::Out.WriteLine("ERROR $($_.Exception.Message)")
    } finally {
        $stream.Dispose()
    }
}
