-- "Update hivey": installs the newest hivey (hivey update + migrate), quits the running hivey app and
-- opens ~/Applications/hivey.app again, so it runs the newest build.
-- Build: osacompile -o ~/Applications/"Update hivey.app" superapp/scripts/update-hivey.applescript, then copy
-- superapp/scripts/update-hivey.icns over its Contents/Resources/applet.icns, delete Contents/Resources/Assets.car and
-- the CFBundleIconName key of Contents/Info.plist (macOS shows Assets.car's script icon over applet.icns), then
-- re-sign: codesign --force --deep -s -
set hv to (POSIX path of (path to home folder)) & ".local/bin/hivey"
set appPath to (POSIX path of (path to home folder)) & "Applications/hivey.app"
display notification "Checking for a new hivey…" with title "Update hivey"
try
	set out to do shell script "export PATH=$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH; " & quoted form of hv & " update 2>&1 | tail -1; " & quoted form of hv & " migrate >/dev/null 2>&1; true"
on error errMsg
	set out to "update failed: " & errMsg
end try
display notification out with title "Update hivey"
if application id "dev.hivey.superapp" is running then
	tell application id "dev.hivey.superapp" to quit
	repeat 40 times
		if application id "dev.hivey.superapp" is not running then exit repeat
		delay 0.25
	end repeat
	if application id "dev.hivey.superapp" is running then do shell script "pkill -f 'hivey.app/Contents/MacOS/superapp'; sleep 1; true"
end if
delay 0.5
do shell script "open " & quoted form of appPath
