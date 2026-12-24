import { QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ErrorBoundary } from '../features/errors';
import { queryClient } from '../state/tanstack/queryClient';
import { routes } from './routes';
import { ThemeProvider } from './ThemeProvider';

const router = createBrowserRouter(routes);

export default function App() {
  return (
    // The outermost boundary covers what the routes' cannot: the theme
    // provider and the router itself.
    <ErrorBoundary name="app">
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
