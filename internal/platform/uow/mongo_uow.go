package uow

import (
	"context"

	"go.mongodb.org/mongo-driver/mongo"
)

type sessionCtxKey struct{}

// MongoUnitOfWork implements UnitOfWork using MongoDB client sessions.
type MongoUnitOfWork struct {
	client *mongo.Client
}

func NewMongoUnitOfWork(client *mongo.Client) *MongoUnitOfWork {
	return &MongoUnitOfWork{client: client}
}

func (m *MongoUnitOfWork) Do(ctx context.Context, fn func(ctx context.Context) error) error {
	if m.client == nil {
		return fn(ctx)
	}
	session, err := m.client.StartSession()
	if err != nil {
		return err
	}
	defer session.EndSession(ctx)

	_, err = session.WithTransaction(ctx, func(sessCtx mongo.SessionContext) (any, error) {
		return nil, fn(context.WithValue(sessCtx, sessionCtxKey{}, sessCtx))
	})
	return err
}

func SessionFromContext(ctx context.Context) mongo.SessionContext {
	if s, ok := ctx.Value(sessionCtxKey{}).(mongo.SessionContext); ok {
		return s
	}
	return nil
}
