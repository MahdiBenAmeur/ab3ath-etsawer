#!/bin/bash
# lab/robot/project.sh: the Xcode project of the robot and of the small app with a browser inside, in /tmp/robot
[ -d /tmp/robot/Robot.xcodeproj ] && exit 0
rm -rf /tmp/robot; cp -r "$(cd "$(dirname "$0")" && pwd)" /tmp/robot; cd /tmp/robot
curl -sSL -o x.zip https://github.com/yonaskolb/XcodeGen/releases/latest/download/xcodegen.zip && unzip -q x.zip && ./xcodegen/bin/xcodegen generate
