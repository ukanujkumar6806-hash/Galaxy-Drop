# A small window with known controls, for test/helper.live.mjs.
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form -Property @{ Text = 'Swoop test form'; Width = 420; Height = 300; StartPosition = 'CenterScreen'; TopMost = $true }
$email = New-Object System.Windows.Forms.TextBox -Property @{ AccessibleName = 'Email'; Text = 'sam@example.com'; Left = 20; Top = 20; Width = 300 }
$password = New-Object System.Windows.Forms.TextBox -Property @{ AccessibleName = 'Password'; Text = 'secret-words'; UseSystemPasswordChar = $true; Left = 20; Top = 60; Width = 300 }
$remember = New-Object System.Windows.Forms.CheckBox -Property @{ Text = 'Remember me'; Left = 20; Top = 100; Width = 200 }
$grey = New-Object System.Windows.Forms.Button -Property @{ Text = 'Not yet'; Enabled = $false; Left = 20; Top = 150; Width = 100 }
$send = New-Object System.Windows.Forms.Button -Property @{ Text = 'Send'; Left = 140; Top = 150; Width = 100 }
$send.Add_Click({ $form.Text = 'Swoop test form: sent' })
$form.Controls.AddRange(@($email, $password, $remember, $grey, $send))
[void]$form.ShowDialog()
