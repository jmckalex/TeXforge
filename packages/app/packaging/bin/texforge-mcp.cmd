@echo off
rem TeXforge's MCP server for an AI assistant (docs/23-mcp.md): the program itself started
rem without a window, on one project folder. Shipped as resources\bin\texforge-mcp.cmd.
rem
rem   texforge-mcp.cmd --project "<folder>"
rem
rem Standard input and output carry the Model Context Protocol; it quits when its input closes.
rem TEXFORGE_MCP=1 is all it sets: RunAsNode stays off, nothing else is loosened.
setlocal
set "ELECTRON_RUN_AS_NODE="
set "TEXFORGE_MCP=1"
"%~dp0..\..\TeXforge.exe" %*
exit /b %ERRORLEVEL%
