import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthRoute } from './components/AuthRoute';
import { ErrorBoundary } from './components/v4/ErrorBoundary';
import Login from './pages/Login';
import AppLayout from './layouts/AppLayout';

const App = () => {
  return (
    <ErrorBoundary scope="root">
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />

          {/* Protected Routes */}
          <Route
            path="/*"
            element={
              <AuthRoute>
                <AppLayout />
              </AuthRoute>
            }
          />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
};

export default App;
