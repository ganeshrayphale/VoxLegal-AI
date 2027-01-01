import os
import re
import faiss
import numpy as np
from typing import List, Dict, Any
from sentence_transformers import SentenceTransformer

# Load Sentence Transformer embedding model
# all-MiniLM-L6-v2 outputs 384-dimensional dense vectors
EMBEDDING_MODEL_NAME = "all-MiniLM-L6-v2"
embedding_model = SentenceTransformer(EMBEDDING_MODEL_NAME)
VECTOR_DIMENSION = 384
TOKEN_PATTERN = re.compile(r"[a-z0-9]+")
STOP_WORDS = {
    "a", "about", "an", "and", "are", "as", "at", "be", "by", "can", "do",
    "for", "from", "give", "i", "in", "involved", "is", "it", "me", "of",
    "on", "please", "tell", "that", "the", "this", "to", "what", "who",
    "with", "you",
}

class LegalVectorStore:
    def __init__(self):
        # IndexFlatIP (Inner Product) with L2 normalized vectors = Cosine Similarity
        self.index = faiss.IndexFlatIP(VECTOR_DIMENSION)
        self.clauses_metadata: List[Dict[str, Any]] = []

    def _normalize_vectors(self, vectors: np.ndarray) -> np.ndarray:
        """L2-normalize vectors for Cosine Similarity."""
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        norms[norms == 0] = 1.0
        return vectors / norms

    def index_document_clauses(self, clauses: List[Dict[str, Any]]) -> int:
        """
        Generates embeddings for each legal clause and indexes them in FAISS.
        """
        if not clauses:
            return 0

        # Reset index and metadata for active document
        self.index = faiss.IndexFlatIP(VECTOR_DIMENSION)
        self.clauses_metadata = clauses

        # Extract text strings for embedding
        texts = [clause["text"] for clause in clauses]

        # Generate embeddings
        embeddings = embedding_model.encode(texts, convert_to_numpy=True)
        normalized_embeddings = self._normalize_vectors(embeddings.astype("float32"))

        # Add to FAISS index
        self.index.add(normalized_embeddings)
        return self.index.ntotal

    def search_similar_clauses(self, query: str, top_k: int = 3) -> List[Dict[str, Any]]:
        """
        Combines semantic similarity with lexical relevance to retain exact names,
        headings, and legal terms that dense embeddings may rank poorly.
        """
        if self.index.ntotal == 0:
            return []

        query_terms = {
            token for token in TOKEN_PATTERN.findall(query.lower())
            if token not in STOP_WORDS
        }
        lowered_query = query.lower()
        if re.search(r"\b(part(?:y|ies)|petitioner|respondent|plaintiff|defendant)\b", lowered_query):
            query_terms.update({"petitioner", "respondent", "plaintiff", "defendant"})
        if re.search(r"\b(what is|what's|tell me about|summari[sz])\b", lowered_query) and re.search(
            r"\b(case|judgment|decision)\b", lowered_query
        ):
            query_terms.update({"headnote", "facts", "issue", "held", "judgment"})

        document_tokens = [
            TOKEN_PATTERN.findall(str(clause.get("text", "")).lower())
            for clause in self.clauses_metadata
        ]
        document_frequency: Dict[str, int] = {}
        for tokens in document_tokens:
            for term in set(tokens):
                document_frequency[term] = document_frequency.get(term, 0) + 1

        lexical_scores = []
        document_count = len(document_tokens)
        for tokens in document_tokens:
            frequencies: Dict[str, int] = {}
            for term in tokens:
                frequencies[term] = frequencies.get(term, 0) + 1

            score = 0.0
            for term in query_terms:
                frequency = frequencies.get(term, 0)
                if frequency:
                    doc_frequency = document_frequency.get(term, 0)
                    inverse_frequency = np.log(
                        1 + (document_count - doc_frequency + 0.5) / (doc_frequency + 0.5)
                    )
                    score += inverse_frequency * (frequency * 2.2) / (frequency + 1.2)
            lexical_scores.append(float(score))

        max_lexical_score = max(lexical_scores, default=0.0)

        query_embedding = embedding_model.encode([query], convert_to_numpy=True)
        normalized_query = self._normalize_vectors(query_embedding.astype("float32"))

        scores, indices = self.index.search(normalized_query, k=self.index.ntotal)

        results = []
        for score, idx in zip(scores[0], indices[0]):
            if idx >= 0 and idx < len(self.clauses_metadata):
                clause_data = dict(self.clauses_metadata[idx])
                clause_data["similarity_score"] = float(score)
                lexical_score = lexical_scores[idx]
                clause_data["lexical_score"] = (
                    lexical_score / max_lexical_score if max_lexical_score else 0.0
                )
                clause_data["relevance_score"] = (
                    max(0.0, float(score)) * 0.7
                    + clause_data["lexical_score"] * 0.3
                )
                results.append(clause_data)

        results.sort(key=lambda clause: clause["relevance_score"], reverse=True)
        return results[: min(top_k, len(results))]

# Global Vector Store Instance for backend session
vector_store = LegalVectorStore()
