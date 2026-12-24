# RAG Service Tests

Tests for the `rag_service` backend: the KMS boot unwrap, the caller's provider key, retrieval, the Excel endpoints and their SQL validation, internal-caller trust, and log redaction. OpenAI, Chroma and the workbook file are replaced by doubles, so no service has to run.

```bash
.venv/rag_service/bin/python -m pytest tests/rag_service -q   # Windows: .venv/rag_service/Scripts/python
```
