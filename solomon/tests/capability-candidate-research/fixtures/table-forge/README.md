# table-forge

table-forge finds the tables on each page of a PDF and writes every table to its own CSV file.

## How it works

1. Each page is split into text boxes with their coordinates.
2. Boxes that line up in rows and columns are grouped into a table.
3. Merged header cells are repeated across the columns they span.
4. Each table is written as `page-<n>-table-<m>.csv` in the output folder.

## Command line

```console
$ table-forge extract report.pdf --out tables/
wrote tables/page-1-table-1.csv
```

Options:

- `--pages 1-3` limits extraction to a page range.
- `--min-rows N` skips tables with fewer than N rows (default 2).

## Python

    from table_forge import extract_tables
    for table in extract_tables("report.pdf"):
        print(table.to_csv())

<pre>
table-forge --version
</pre>

## Licence

table-forge is licensed under the GNU Affero General Public License v3.0.
