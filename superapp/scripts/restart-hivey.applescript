-- "Restart hivey": installs the newest hivey (hivey update + migrate), quits the running hivey app and
-- opens ~/Applications/hivey.app again, so it runs the newest build.
-- Build: osacompile -o ~/Applications/"Restart hivey.app" superapp/scripts/restart-hivey.applescript, then copy
-- superapp/scripts/restart-hivey.icns over its Contents/Resources/applet.icns and re-sign: codesign --force --deep -s -
set hv to (POSIX path of (path to home folder)) & ".local/bin/hivey"
set appPath to (POSIX path of (path to home folder)) & "Applications/hivey.app"
display notification "Checking for a new hivey…" with title "Restart hivey"
try
	set out to do shell script "export PATH=$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH; " & quoted form of hv & " update 2>&1 | tail -1; " & quoted form of hv & " migrate >/dev/null 2>&1; true"
on error errMsg
	set out to "update failed: " & errMsg
end try
display notification out with title "Restart hivey"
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
