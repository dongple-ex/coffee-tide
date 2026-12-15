param([Parameter(Mandatory)][ValidateSet('protect','unprotect','confirm','choose','tray')][string]$Action)
$ErrorActionPreference = 'Stop'
try {
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
    if ($Action -eq 'tray') {
        Add-Type -AssemblyName System.Windows.Forms
        [Windows.Forms.Application]::EnableVisualStyles()
        $request = ConvertFrom-Json -InputObject $reader.ReadLine()
        $menu = [Windows.Forms.ContextMenuStrip]::new()
        $status = $menu.Items.Add($request.status)
        $status.Enabled = $false
        $last = $menu.Items.Add($request.last)
        $last.Enabled = $false
        $share = $menu.Items.Add($request.share)
        $share.add_Click({ [Console]::Out.WriteLine('share') })
        $pause = $menu.Items.Add($request.pause)
        $pause.add_Click({ [Console]::Out.WriteLine('pause') })
        $icon = [Windows.Forms.NotifyIcon]::new()
        $icon.Icon = [Drawing.SystemIcons]::Information
        $icon.Text = 'CoffeeTide Telegram'
        $icon.ContextMenuStrip = $menu
        $icon.Visible = $true
        $timer = [Windows.Forms.Timer]::new()
        $timer.Interval = 350
        $script:inputLine = $reader.ReadLineAsync()
        $timer.add_Tick({
            if (!$script:inputLine.IsCompleted) { return }
            try {
                $line = $script:inputLine.GetAwaiter().GetResult()
                if ($null -eq $line) {
                    [Windows.Forms.Application]::ExitThread()
                    return
                }
                $next = ConvertFrom-Json -InputObject $line
                $status.Text = $next.status
                $last.Text = $next.last
                $script:inputLine = $reader.ReadLineAsync()
            } catch {
                [Windows.Forms.Application]::ExitThread()
            }
        })
        $timer.Start()
        [Console]::Out.WriteLine('ready')
        try {
            [Windows.Forms.Application]::Run()
        } finally {
            $timer.Dispose()
            $icon.Visible = $false
            $icon.Dispose()
            $menu.Dispose()
            $reader.Dispose()
        }
        exit 0
    }
    $payload = $reader.ReadToEnd()
    $reader.Dispose()
    if ($Action -eq 'choose') {
        Add-Type -AssemblyName System.Windows.Forms
        [Windows.Forms.Application]::EnableVisualStyles()
        $picker = [Windows.Forms.OpenFileDialog]::new()
        $picker.Title = $payload
        $picker.Filter = 'Markdown / TXT (*.md, *.txt)|*.md;*.txt'
        $picker.DereferenceLinks = $false
        $picker.Multiselect = $false
        $picker.CheckFileExists = $true
        $picker.RestoreDirectory = $true
        if ($picker.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) {
            [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($picker.FileName)))
        }
        $picker.Dispose()
        exit 0
    }
    if ($Action -ne 'confirm') {
        Add-Type -AssemblyName System.Security
        $bytes = [Convert]::FromBase64String($payload)
        $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
        if ($Action -eq 'protect') {
            $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
        } else {
            $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope)
        }
        [Console]::Out.WriteLine([Convert]::ToBase64String($result))
        exit 0
    }

    $request = ConvertFrom-Json -InputObject $payload
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = [Windows.Forms.Form]::new()
    $form.Text = $request.title
    $form.FormBorderStyle = 'FixedDialog'
    $form.StartPosition = 'CenterScreen'
    $form.AutoSize = $true
    $form.AutoSizeMode = 'GrowAndShrink'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.TopMost = $true
    $form.Font = [Drawing.SystemFonts]::MessageBoxFont
    $panel = [Windows.Forms.FlowLayoutPanel]::new()
    $panel.AutoSize = $true
    $panel.AutoSizeMode = 'GrowAndShrink'
    $panel.FlowDirection = 'TopDown'
    $panel.WrapContents = $false
    $panel.Padding = 18
    $form.Controls.Add($panel)
    foreach ($text in @($request.message, $request.detail)) {
        $label = [Windows.Forms.Label]::new()
        $label.Text = $text
        $label.UseMnemonic = $false
        $label.AutoSize = $true
        $label.MaximumSize = [Drawing.Size]::new(500, 0)
        $label.Margin = [Windows.Forms.Padding]::new(4, 4, 4, 14)
        $panel.Controls.Add($label)
    }
    $check = [Windows.Forms.CheckBox]::new()
    $check.FlatStyle = 'System'
    $check.Text = $request.checkboxLabel
    $check.UseMnemonic = $false
    $check.AutoSize = $true
    $check.Checked = $false
    $panel.Controls.Add($check)
    $buttons = [Windows.Forms.FlowLayoutPanel]::new()
    $buttons.AutoSize = $true
    $buttons.Margin = [Windows.Forms.Padding]::new(0, 14, 0, 0)
    $panel.Controls.Add($buttons)
    $cancel = [Windows.Forms.Button]::new()
    $cancel.Text = $request.buttons[0]
    $cancel.DialogResult = 'Cancel'
    $ok = [Windows.Forms.Button]::new()
    $ok.Text = $request.buttons[1]
    $ok.Enabled = $false
    $ok.DialogResult = 'OK'
    foreach ($button in @($cancel, $ok)) {
        $button.FlatStyle = 'System'
        $button.AutoSize = $true
        $button.MinimumSize = [Drawing.Size]::new(94, 32)
        $buttons.Controls.Add($button)
    }
    $check.Add_CheckedChanged({ $ok.Enabled = $check.Checked })
    $form.CancelButton = $cancel
    $form.AcceptButton = $cancel
    $form.Add_Shown({ $form.ActiveControl = $cancel })
    $choice = $form.ShowDialog()
    $approved = $choice -eq [Windows.Forms.DialogResult]::OK -and $check.Checked
    $form.Dispose()
    if ($approved) {
        [Console]::Out.WriteLine('approve')
    } else {
        [Console]::Out.WriteLine('cancel')
    }
} catch {
    [Console]::Error.WriteLine('Windows confirmation or data protection unavailable.')
    exit 1
}
