# Веса модели

`models/tayga.tv` содержит производную от модели **tayga_upos_skipgram_300_2_2019** Андрея Кутузова, опубликованной в NLPL Word Vectors Repository и RusVectōrēs в 2019 году. Исходная модель распространяется по лицензии [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ru). [Запись в каталоге](https://rusvectores.org/ru/models/) · [Исходный архив](https://vectors.nlpl.eu/repository/20/185.zip).

В производной оставлены 40 000 русских слов, унифицированы «е» и «ё», 300-мерные векторы квантизованы до знаковых 8-битных чисел. Воспроизведение с Python 3:

~~~sh
curl -fL https://vectors.nlpl.eu/repository/20/185.zip -o tayga-185.zip
python scripts/prepare-vectors.py tayga-185.zip models/tayga.tv
~~~
