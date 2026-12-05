@echo off
setlocal
chcp 936 >nul
cd /d "%~dp0"
set "DSH_HOME=<WORKBENCH>\DHS_HOME"
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if exist "C:\Program Files\nodejs\node.exe" set "NODE=C:\Program Files\nodejs\node.exe"
if not defined NODE if exist "C:\Users\asus\tools\node-v24.22.3-win-x64\node.exe" set "NODE=C:\Users\asus\tools\node-v24.22.3-win-x64\node.exe"
if not defined NODE if exist "%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "NODE=%DSH_HOME%\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not defined NODE (
  echo [%date% %time%] node not found, abort >> "%~dp0..\���ѽ���.log"
  exit /b 1
)
"%NODE%" "<WORKBENCH>\Ontology\��\����\�ɵ�.mjs" --to evo-ai "�����ѡ�S2 ��ʱ��21:00������ ���� ���� �������� S1/S3�����ź�Ҳ�ǡ��������źţ����ݣ�������" --from ��ʱ�� --go >> "%~dp0..\���ѽ���.log" 2>&1
exit /b %ERRORLEVEL%
