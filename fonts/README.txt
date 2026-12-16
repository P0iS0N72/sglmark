Свои шрифты для печати этикеток.

Положите сюда .ttf-файлы — при сборке Docker-образа они копируются
в контейнер (/usr/share/fonts/truetype/custom/) и используются вместо
запасных Liberation/DejaVu.

Обычно не нужно: Arial, Times New Roman, Courier New и Verdana ставятся
при сборке автоматически (пакет ttf-mscorefonts-installer, нужен интернет).

Если сервер собирается без интернета — скопируйте сюда шрифты из
C:\Windows\Fonts с теми же именами файлов:
  arial.ttf, arialbd.ttf, ariali.ttf, arialbi.ttf
  (при необходимости: tahoma.ttf, tahomabd.ttf, calibri.ttf, calibrib.ttf ...)
и пересоберите образ.
