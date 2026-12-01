Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = "c:\Users\acoscolin\OneDrive - GRUPO SIFU INTEGRACION LABORAL SL\Escritorio\SIFU -OP\HERRAMIENTAS OPERACIONES\HERRAMIENTAS\BCN SIFU"
WshShell.Run "pythonw.exe sifu_unified_api.py", 0, False
